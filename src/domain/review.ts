import { Schema } from "effect"
import { Comment, Handed, Reply } from "./comments"
import { ApprovalId, ChunkId, CommentId, CommitSha, ContentHash, SendId } from "./ids"
import { SessionFacts } from "./session"
import { Pushed, Shipped } from "./ship"

export const Change = Schema.Struct({ branch: Schema.NullOr(Schema.String), base: Schema.String })
export type Change = typeof Change.Type

export const ChangeAt = Schema.Struct({ ...Change.fields, head: CommitSha })
export type ChangeAt = typeof ChangeAt.Type

export const sameChange = (a: Change, b: Change) => a.branch === b.branch && a.base === b.base

export const Mark = Schema.Struct({ chunk: ChunkId, hash: ContentHash, head: CommitSha })
export type Mark = typeof Mark.Type

export const DiffSettings = Schema.Struct({
  layout: Schema.Literals(["unified", "split"]),
  whitespace: Schema.Literals(["show", "hide"])
})
export type DiffSettings = typeof DiffSettings.Type

export const defaultDiffSettings: DiffSettings = { layout: "unified", whitespace: "show" }

export const Page = Schema.Union([
  Schema.TaggedStruct("Overview", {}),
  Schema.TaggedStruct("Chunk", { id: ChunkId })
])
export type Page = typeof Page.Type

export const Counts = Schema.Struct({ adds: Schema.Int, dels: Schema.Int })
export type Counts = typeof Counts.Type

export const ChunkReview = Schema.Union([
  Schema.TaggedStruct("Unreviewed", {}),
  Schema.TaggedStruct("Reviewed", {}),
  Schema.TaggedStruct("Changed", { since: CommitSha, interdiff: Schema.NullOr(Counts) })
])
export type ChunkReview = typeof ChunkReview.Type

interface Hashed {
  readonly id: ChunkId
  readonly hash: ContentHash
}

interface Reviewable {
  readonly id: ChunkId
  readonly review: ChunkReview
}

const markOf = (marks: ReadonlyArray<Mark>, chunk: ChunkId) => marks.find((mark) => mark.chunk === chunk)

export const changedSinceReview = <C extends Hashed>(chunks: ReadonlyArray<C>, marks: ReadonlyArray<Mark>) =>
  chunks.flatMap((chunk) => {
    const mark = markOf(marks, chunk.id)
    return mark === undefined || mark.hash === chunk.hash ? [] : [{ chunk, since: mark.head }]
  })

export const chunkReview = (
  chunk: Hashed,
  marks: ReadonlyArray<Mark>,
  interdiffs: ReadonlyMap<ChunkId, Counts | null>
): ChunkReview => {
  const mark = markOf(marks, chunk.id)
  if (mark === undefined) return { _tag: "Unreviewed" }
  if (mark.hash === chunk.hash) return { _tag: "Reviewed" }
  return { _tag: "Changed", since: mark.head, interdiff: interdiffs.get(chunk.id) ?? null }
}

export const progress = (chunks: ReadonlyArray<Reviewable>) => ({
  reviewed: chunks.filter((chunk) => chunk.review._tag === "Reviewed").length,
  total: chunks.length
})

const toReview = (chunk: Reviewable) => chunk.review._tag !== "Reviewed"

export const firstToReview = (chunks: ReadonlyArray<Reviewable>): ChunkId | undefined =>
  (chunks.find(toReview) ?? chunks[0])?.id

export const nextToReview = (chunks: ReadonlyArray<Reviewable>, current: ChunkId): ChunkId | undefined => {
  const index = chunks.findIndex((chunk) => chunk.id === current)
  const after = [...chunks.slice(index + 1), ...chunks.slice(0, Math.max(index, 0))]
  return after.find((chunk) => chunk.id !== current && toReview(chunk))?.id
}

export const ReviewEvent = Schema.Union([
  Schema.TaggedStruct("Send", {
    id: SendId,
    head: CommitSha,
    content: ContentHash,
    summary: Schema.NullOr(Schema.String)
  }),
  Schema.TaggedStruct("Approval", {
    id: ApprovalId,
    head: CommitSha,
    content: ContentHash,
    summary: Schema.NullOr(Schema.String)
  })
])
export type ReviewEvent = typeof ReviewEvent.Type

export const ReviewState = Schema.Union([
  Schema.TaggedStruct("Unreviewed", {}),
  Schema.TaggedStruct("ReviewedWithComments", { since: CommitSha }),
  Schema.TaggedStruct("Approved", { head: CommitSha, openComments: Schema.Int })
])
export type ReviewState = typeof ReviewState.Type

export const reviewState = (
  content: ContentHash,
  events: ReadonlyArray<ReviewEvent>,
  openComments: number
): ReviewState => {
  const last = events.at(-1)
  if (last === undefined || last.content !== content) return { _tag: "Unreviewed" }
  return last._tag === "Send"
    ? { _tag: "ReviewedWithComments", since: last.head }
    : { _tag: "Approved", head: last.head, openComments }
}

interface Seen {
  readonly id: ChunkId
  readonly hash: ContentHash
}

export const approveCheck = <C extends Seen & Reviewable>(chunks: ReadonlyArray<C>, seen: ReadonlyArray<Seen>) => ({
  changed: chunks.filter((chunk) => seen.find((before) => before.id === chunk.id)?.hash !== chunk.hash),
  unreviewed: chunks.filter(toReview)
})

export const ReviewFacts = Schema.Struct({
  marks: Schema.Array(Mark),
  comments: Schema.Array(Comment),
  replies: Schema.Array(Reply),
  resolved: Schema.Array(CommentId),
  outdated: Schema.Array(CommentId),
  handed: Schema.Array(Handed),
  events: Schema.Array(ReviewEvent),
  session: Schema.NullOr(SessionFacts),
  shipped: Schema.Array(Shipped),
  pushes: Schema.Array(Pushed),
  lastVisit: Schema.NullOr(Page)
})
export type ReviewFacts = typeof ReviewFacts.Type
