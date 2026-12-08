import { Schema } from "effect"
import type { Diff, FileDiff, Hunk } from "./diff"
import { ChunkId, CommentId, CommitSha, FilePath, ReplyId } from "./ids"

export const Side = Schema.Literals(["old", "new"])
export type Side = typeof Side.Type

const LineNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

export const LineRange = Schema.Struct({ side: Side, start: LineNumber, end: LineNumber }).check(
  Schema.makeFilter((range) => range.start <= range.end || "a range ends at or after its start")
)
export type LineRange = typeof LineRange.Type

export const Anchor = Schema.Struct({ path: FilePath, range: LineRange })
export type Anchor = typeof Anchor.Type

export const Place = Schema.Struct({ chunk: ChunkId, ...Anchor.fields })
export type Place = typeof Place.Type

export const Comment = Schema.Struct({
  id: CommentId,
  chunk: ChunkId,
  ...Anchor.fields,
  commit: CommitSha,
  lines: Schema.Array(Schema.String),
  body: Schema.String,
  createdAt: Schema.Int
})
export type Comment = typeof Comment.Type

export const Reply = Schema.Struct({ id: ReplyId, comment: CommentId, body: Schema.String, createdAt: Schema.Int })
export type Reply = typeof Reply.Type

export const CommentState = Schema.Union([
  Schema.TaggedStruct("Open", { place: Place }),
  Schema.TaggedStruct("Outdated", {}),
  Schema.TaggedStruct("Resolved", { place: Schema.NullOr(Place) })
])
export type CommentState = typeof CommentState.Type

export const CommentView = Schema.Struct({
  ...Comment.fields,
  replies: Schema.Array(Reply),
  state: CommentState
})
export type CommentView = typeof CommentView.Type

interface Numbered {
  readonly number: number
  readonly text: string
}

const linesOnSide = (hunk: Hunk, side: Side): ReadonlyArray<Numbered> => {
  const skipped = side === "new" ? "del" : "add"
  const first = side === "new" ? hunk.newStart : hunk.oldStart
  return hunk.lines
    .filter((line) => line.kind !== skipped)
    .map((line, index) => ({ number: first + index, text: line.text }))
}

export const pathOnSide = (file: FileDiff, side: Side): FilePath | null => {
  if (side === "new") return file._tag === "Deleted" ? null : file.path
  if (file._tag === "Added") return null
  return file._tag === "Renamed" ? file.from : file.path
}

export const linesIn = (files: ReadonlyArray<FileDiff>, anchor: Anchor): ReadonlyArray<string> | null => {
  const { side, start, end } = anchor.range
  for (const file of files) {
    if (pathOnSide(file, side) !== anchor.path) continue
    for (const hunk of file.hunks) {
      const lines = linesOnSide(hunk, side).filter((line) => line.number >= start && line.number <= end)
      if (lines.length === end - start + 1) return lines.map((line) => line.text)
    }
  }
  return null
}

interface Owned {
  readonly id: ChunkId
  readonly files: ReadonlyArray<FileDiff>
}

export const ownerOf = (chunks: ReadonlyArray<Owned>, anchor: Anchor): ChunkId | undefined =>
  chunks.find((chunk) => linesIn(chunk.files, anchor) !== null)?.id

export const lineMover = (hunks: ReadonlyArray<Hunk>) => {
  const inHunks = new Map<number, number | null>()
  const shifts: Array<{ readonly from: number; readonly by: number }> = []
  for (const hunk of hunks) {
    let before = hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart
    let after = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart
    for (const line of hunk.lines) {
      if (line.kind === "add") {
        after++
        continue
      }
      inHunks.set(before, line.kind === "del" ? null : after)
      before++
      if (line.kind === "context") after++
    }
    shifts.push({ from: before, by: after - before })
  }
  return (line: number): number | null => {
    const moved = inHunks.get(line)
    if (moved !== undefined) return moved
    return line + (shifts.findLast((shift) => shift.from <= line)?.by ?? 0)
  }
}

export const relocate = (anchor: Anchor, diff: Diff): Anchor | null => {
  const file = diff.files.find((candidate) => pathOnSide(candidate, "old") === anchor.path)
  if (file === undefined) return anchor
  if (file._tag === "Deleted") return null
  const move = lineMover(file.hunks)
  const { start, end } = anchor.range
  const moved = Array.from({ length: end - start + 1 }, (_, offset) => move(start + offset))
  const first = moved[0]
  const last = moved.at(-1)
  if (moved.includes(null) || first == null || last == null || last - first !== end - start) return null
  return { path: file.path, range: { ...anchor.range, start: first, end: last } }
}

export const placeComment = (
  comment: Comment,
  moves: Diff | undefined,
  chunks: ReadonlyArray<Owned>
): Place | null => {
  const written = { path: comment.path, range: comment.range }
  const anchor = moves === undefined ? written : relocate(written, moves)
  if (anchor === null) return null
  const chunk = ownerOf(chunks, anchor)
  return chunk === undefined ? null : { chunk, ...anchor }
}

export const commentState = (
  id: CommentId,
  place: Place | null,
  facts: { readonly resolved: ReadonlySet<CommentId>; readonly outdated: ReadonlySet<CommentId> }
): CommentState => {
  const live = facts.outdated.has(id) ? null : place
  if (facts.resolved.has(id)) return { _tag: "Resolved", place: live }
  return live === null ? { _tag: "Outdated" } : { _tag: "Open", place: live }
}

export const isOpen = (state: CommentState) => state._tag === "Open"

export const placeOf = (state: CommentState): Place | null => state._tag === "Outdated" ? null : state.place

export const shownIn = (comment: CommentView): ChunkId => placeOf(comment.state)?.chunk ?? comment.chunk

export const openCommentsIn = (comments: ReadonlyArray<CommentView>, chunk: ChunkId) =>
  comments.filter((comment) => isOpen(comment.state) && shownIn(comment) === chunk).length
