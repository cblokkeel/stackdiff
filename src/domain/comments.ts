import { Schema } from "effect"
import { type Diff, type FileDiff, type Hunk, lineCounts, pathsOf, textLines } from "./diff"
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

export const Quote = Schema.Struct({ ...Anchor.fields, commit: CommitSha, lines: Schema.Array(Schema.String) })
export type Quote = typeof Quote.Type

export const Comment = Schema.Struct({
  id: CommentId,
  chunk: ChunkId,
  ...Quote.fields,
  body: Schema.String,
  createdAt: Schema.Int
})
export type Comment = typeof Comment.Type

export const AgentReply = Schema.Union([
  Schema.TaggedStruct("Note", {}),
  Schema.TaggedStruct("Fix", { since: CommitSha, commit: CommitSha }),
  Schema.TaggedStruct("Question", {})
])
export type AgentReply = typeof AgentReply.Type

export const ReplyKind = Schema.Literals(["note", "fix", "question"])
export type ReplyKind = typeof ReplyKind.Type

export const ReplyAuthor = Schema.Union([
  Schema.TaggedStruct("You", {}),
  Schema.TaggedStruct("Agent", { name: Schema.String, reply: AgentReply })
])
export type ReplyAuthor = typeof ReplyAuthor.Type

export const Reply = Schema.Struct({
  id: ReplyId,
  comment: CommentId,
  author: ReplyAuthor,
  body: Schema.String,
  createdAt: Schema.Int
})
export type Reply = typeof Reply.Type

export const Handed = Schema.Struct({ comment: CommentId, after: Schema.Int, head: CommitSha, toAgentAt: Schema.NullOr(Schema.Int) })
export type Handed = typeof Handed.Type

const Live = Schema.NullOr(Place)

export const CommentState = Schema.Union([
  Schema.TaggedStruct("Open", { place: Live }),
  Schema.TaggedStruct("Sent", { place: Live }),
  Schema.TaggedStruct("Asked", { place: Live }),
  Schema.TaggedStruct("Addressed", { place: Live, commit: CommitSha }),
  Schema.TaggedStruct("Outdated", {}),
  Schema.TaggedStruct("Resolved", { place: Live })
])
export type CommentState = typeof CommentState.Type

export const FixSite = Schema.Struct({ commit: CommitSha, chunk: ChunkId, num: Schema.Int })
export type FixSite = typeof FixSite.Type

export const FixSize = Schema.Struct({
  reply: ReplyId,
  adds: Schema.Int,
  dels: Schema.Int,
  files: Schema.Int,
  elsewhere: Schema.Int
})
export type FixSize = typeof FixSize.Type

export const CommentView = Schema.Struct({
  ...Comment.fields,
  replies: Schema.Array(Reply),
  state: CommentState,
  unsent: Schema.Boolean,
  deletable: Schema.Boolean,
  fixedIn: Schema.Array(FixSite),
  fixes: Schema.Array(FixSize)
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

export const showsFile = (files: ReadonlyArray<FileDiff>, anchor: Anchor) =>
  files.some((file) => pathOnSide(file, anchor.range.side) === anchor.path)

export const linesInText = (text: string, { start, end }: LineRange): ReadonlyArray<string> | null => {
  const lines = textLines(text)
  return end <= lines.length ? lines.slice(start - 1, end) : null
}

interface Owned {
  readonly id: ChunkId
  readonly files: ReadonlyArray<FileDiff>
}

export const ownerOf = (chunks: ReadonlyArray<Owned>, anchor: Anchor): ChunkId | undefined =>
  chunks.find((chunk) => linesIn(chunk.files, anchor) !== null)?.id

const walk = (hunks: ReadonlyArray<Hunk>) => {
  const kept = new Map<number, number>()
  const deletedAt = new Map<number, number>()
  const shifts: Array<{ readonly from: number; readonly by: number }> = []
  for (const hunk of hunks) {
    let before = hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart
    let after = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart
    for (const line of hunk.lines) {
      if (line.kind === "add") {
        after++
        continue
      }
      if (line.kind === "del") deletedAt.set(before, after)
      else kept.set(before, after++)
      before++
    }
    shifts.push({ from: before, by: after - before })
  }
  const shifted = (line: number) => line + (shifts.findLast((shift) => shift.from <= line)?.by ?? 0)
  return { kept, deletedAt, shifted }
}

export const lineMover = (hunks: ReadonlyArray<Hunk>) => {
  const { kept, deletedAt, shifted } = walk(hunks)
  return (line: number): number | null => deletedAt.has(line) ? null : kept.get(line) ?? shifted(line)
}

const nearLineMover = (hunks: ReadonlyArray<Hunk>) => {
  const { kept, deletedAt, shifted } = walk(hunks)
  return (line: number): number => kept.get(line) ?? deletedAt.get(line) ?? shifted(line)
}

const fileAt = (anchor: Anchor, diff: Diff) => diff.files.find((candidate) => pathOnSide(candidate, "old") === anchor.path)

export const relocate = (anchor: Anchor, diff: Diff): Anchor | null => {
  const file = fileAt(anchor, diff)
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

const relocateNear = (anchor: Anchor, diff: Diff): Anchor | null => {
  const file = fileAt(anchor, diff)
  if (file === undefined) return anchor
  if (file._tag === "Deleted") return null
  const move = nearLineMover(file.hunks)
  const start = move(anchor.range.start)
  return { path: file.path, range: { ...anchor.range, start, end: Math.max(start, move(anchor.range.end)) } }
}

const addedLines = (hunk: Hunk): ReadonlyArray<number> =>
  hunk.lines
    .filter((line) => line.kind !== "del")
    .flatMap((line, index) => line.kind === "add" ? [hunk.newStart + index] : [])

export const chunksChangedBy = (
  fix: Diff,
  sinceFix: Diff | null,
  chunks: ReadonlyArray<Owned>
): ReadonlyArray<ChunkId> => {
  const changed = new Set(fix.files.flatMap((file) =>
    file._tag === "Deleted" ? [] : file.hunks.flatMap(addedLines).flatMap((line) => {
      const atFix: Anchor = { path: file.path, range: { side: "new", start: line, end: line } }
      const atHead = sinceFix === null ? atFix : relocate(atFix, sinceFix)
      const owner = atHead === null ? undefined : ownerOf(chunks, atHead)
      return owner === undefined ? [] : [owner]
    })
  ))
  return chunks.filter((chunk) => changed.has(chunk.id)).map((chunk) => chunk.id)
}

type Fix = Extract<AgentReply, { readonly _tag: "Fix" }>

export const fixOf = (reply: Reply): Fix | null =>
  reply.author._tag === "Agent" && reply.author.reply._tag === "Fix" ? reply.author.reply : null

export const fixedSince = (
  comment: Pick<Comment, "id" | "commit">,
  handed: ReadonlyArray<Handed>,
  replies: ReadonlyArray<Reply>
): CommitSha => {
  const handing = handed.findLast((candidate) => candidate.comment === comment.id && candidate.toAgentAt !== null)
  if (handing?.toAgentAt == null) return comment.commit
  const sent = handing.toAgentAt
  const fixesSince = replies.filter((reply) => reply.createdAt >= sent).map(fixOf).filter((fix) => fix !== null)
  return fixesSince.at(-1)?.commit ?? handing.head
}

export const fixPathsOf = (comment: Pick<CommentView, "path" | "state">): ReadonlyArray<FilePath> => {
  const place = placeOf(comment.state)
  return place === null || place.path === comment.path ? [comment.path] : [comment.path, place.path]
}

export const isOnPaths = (file: FileDiff, paths: ReadonlyArray<FilePath>) =>
  pathsOf([file]).some((path) => paths.includes(path))

export const fixSize = (reply: ReplyId, files: ReadonlyArray<FileDiff>, paths: ReadonlyArray<FilePath>): FixSize => {
  const here = files.filter((file) => isOnPaths(file, paths))
  return { reply, ...lineCounts(here), files: files.length, elsewhere: files.length - here.length }
}

export type FixLink =
  | { readonly _tag: "NoChange" }
  | { readonly _tag: "InFile"; readonly adds: number; readonly dels: number; readonly whole: number | null }
  | { readonly _tag: "Elsewhere"; readonly files: number }

export const fixLink = (size: FixSize): FixLink => {
  if (size.files === 0) return { _tag: "NoChange" }
  if (size.adds + size.dels === 0) return { _tag: "Elsewhere", files: size.files }
  return { _tag: "InFile", adds: size.adds, dels: size.dels, whole: size.elsewhere > 0 ? size.files : null }
}

export const unsentFrom = (comments: ReadonlyArray<CommentView>, chunk: ChunkId | null) =>
  comments.filter((comment) => comment.unsent && (chunk === null || shownIn(comment) === chunk))

export interface Placement {
  readonly exact: Place | null
  readonly near: Place | null
}

export const placeComment = (
  comment: Comment,
  moves: Diff | undefined,
  chunks: ReadonlyArray<Owned>
): Placement => {
  const written = { path: comment.path, range: comment.range }
  const writtenIn = chunks.find((chunk) => chunk.id === comment.chunk)
  const inChunk = (anchor: Anchor | null): Place | null => {
    if (anchor === null) return null
    const chunk = ownerOf(chunks, anchor) ?? (writtenIn !== undefined && showsFile(writtenIn.files, anchor) ? writtenIn.id : undefined)
    return chunk === undefined ? null : { chunk, ...anchor }
  }
  if (moves === undefined) {
    const place = inChunk(written)
    return { exact: place, near: place }
  }
  return { exact: inChunk(relocate(written, moves)), near: inChunk(relocateNear(written, moves)) }
}

export interface Thread {
  readonly place: Place | null
  readonly near: Place | null
  readonly outdated: boolean
  readonly resolved: boolean
  readonly replies: ReadonlyArray<Reply>
  readonly handed: ReadonlyArray<Handed>
}

type Move = { readonly _tag: "Handed" } | { readonly _tag: "Replied"; readonly author: ReplyAuthor }

const lastMove = (thread: Thread): Move | undefined => {
  const lastHanding = Math.max(-1, ...thread.handed.filter((handing) => handing.toAgentAt !== null).map((handing) => handing.after))
  if (lastHanding >= thread.replies.length) return { _tag: "Handed" }
  const last = thread.replies.at(-1)
  return last === undefined ? undefined : { _tag: "Replied", author: last.author }
}

const withAgent = (thread: Thread) =>
  thread.handed.some((handing) => handing.toAgentAt !== null) || thread.replies.some((reply) => reply.author._tag === "Agent")

const conversationState = (move: Move | undefined, place: Place | null): CommentState => {
  if (move?._tag === "Handed") return { _tag: "Sent", place }
  if (move === undefined || move.author._tag === "You") return { _tag: "Open", place }
  const { reply } = move.author
  switch (reply._tag) {
    case "Fix":
      return { _tag: "Addressed", place, commit: reply.commit }
    case "Question":
      return { _tag: "Asked", place }
    case "Note":
      return { _tag: "Open", place }
  }
}

export const commentState = (thread: Thread): CommentState => {
  const live = thread.outdated ? null : thread.place
  if (thread.resolved) return { _tag: "Resolved", place: live }
  if (withAgent(thread)) return conversationState(lastMove(thread), thread.place ?? thread.near)
  return live === null ? { _tag: "Outdated" } : { _tag: "Open", place: live }
}

export const needsSend = (thread: Thread, state: CommentState) => {
  const yourLast = thread.replies.findLastIndex((reply) => reply.author._tag === "You") + 1
  return state._tag === "Open" && !thread.handed.some((handing) => handing.after >= yourLast)
}

export const canDelete = (thread: Thread) => !withAgent(thread)

export const isOpen = (state: CommentState) => state._tag !== "Outdated" && state._tag !== "Resolved"

export const placeOf = (state: CommentState): Place | null => state._tag === "Outdated" ? null : state.place

export const shownIn = (comment: CommentView): ChunkId => placeOf(comment.state)?.chunk ?? comment.chunk

export const openCommentsIn = (comments: ReadonlyArray<CommentView>, chunk: ChunkId) =>
  comments.filter((comment) => isOpen(comment.state) && shownIn(comment) === chunk).length

export const askedIn = (comments: ReadonlyArray<CommentView>, chunk: ChunkId) =>
  comments.some((comment) => comment.state._tag === "Asked" && shownIn(comment) === chunk)
