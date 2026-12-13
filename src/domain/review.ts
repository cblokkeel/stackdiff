import { Schema } from "effect"
import { Comment, fixOf, Handed, Reply } from "./comments"
import { type FileDiff, pathsOf } from "./diff"
import { ChunkId, CommentId, CommitSha, ContentHash, SendId, ShipId } from "./ids"
import { SessionFacts } from "./session"
import { Pushed, Shipped } from "./ship"
import { whitespaceSensitive } from "./whitespace"

export const Change = Schema.Struct({ branch: Schema.NullOr(Schema.String), base: Schema.String })
export type Change = typeof Change.Type

export const ChangeAt = Schema.Struct({ ...Change.fields, head: CommitSha })
export type ChangeAt = typeof ChangeAt.Type

export const sameChange = (a: Change, b: Change) => a.branch === b.branch && a.base === b.base

export const Approval = Schema.Struct({ chunk: ChunkId, hash: ContentHash, head: CommitSha })
export type Approval = typeof Approval.Type

export const DiffSettings = Schema.Struct({
  layout: Schema.Literals(["unified", "split"]),
  whitespace: Schema.Literals(["show", "hide"])
})
export type DiffSettings = typeof DiffSettings.Type

export const defaultDiffSettings: DiffSettings = { layout: "unified", whitespace: "hide" }

export const Page = Schema.Union([
  Schema.TaggedStruct("Overview", {}),
  Schema.TaggedStruct("Chunk", { id: ChunkId })
])
export type Page = typeof Page.Type

export const Counts = Schema.Struct({ adds: Schema.Int, dels: Schema.Int })
export type Counts = typeof Counts.Type

export const ChunkReview = Schema.Union([
  Schema.TaggedStruct("Unreviewed", {}),
  Schema.TaggedStruct("Approved", {}),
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

const approvalOf = (approvals: ReadonlyArray<Approval>, chunk: ChunkId) =>
  approvals.find((approval) => approval.chunk === chunk)

export const changedSinceApproval = <C extends Hashed>(chunks: ReadonlyArray<C>, approvals: ReadonlyArray<Approval>) =>
  chunks.flatMap((chunk) => {
    const approval = approvalOf(approvals, chunk.id)
    return approval === undefined || approval.hash === chunk.hash ? [] : [{ chunk, since: approval.head }]
  })

export const chunkReview = (
  chunk: Hashed,
  approvals: ReadonlyArray<Approval>,
  interdiffs: ReadonlyMap<ChunkId, Counts | null>
): ChunkReview => {
  const approval = approvalOf(approvals, chunk.id)
  if (approval === undefined) return { _tag: "Unreviewed" }
  if (approval.hash === chunk.hash) return { _tag: "Approved" }
  return { _tag: "Changed", since: approval.head, interdiff: interdiffs.get(chunk.id) ?? null }
}

export type Changed = Extract<ChunkReview, { _tag: "Changed" }>

const nothingShown = (counts: Counts | null) => counts !== null && counts.adds === 0 && counts.dels === 0

export const onlyWhitespaceChanged = (review: Changed, settings: DiffSettings) =>
  settings.whitespace === "hide" && nothingShown(review.interdiff)

export const Showing = Schema.Literals(["interdiff", "full"])
export type Showing = typeof Showing.Type

export const shownDiff = (review: ChunkReview, settings: DiffSettings, showing: Showing) =>
  review._tag === "Changed" && review.interdiff !== null && showing === "interdiff"
    ? { since: review.since, whitespace: onlyWhitespaceChanged(review, settings) ? "show" as const : settings.whitespace }
    : { since: null, whitespace: settings.whitespace }

export const carriedOver = (input: {
  readonly chunks: ReadonlyArray<Hashed & { readonly files: ReadonlyArray<FileDiff> }>
  readonly approvals: ReadonlyArray<Approval>
  readonly interdiffs: ReadonlyMap<ChunkId, Counts | null>
  readonly whitespace: DiffSettings["whitespace"]
  readonly head: CommitSha
}): ReadonlyArray<Approval> =>
  input.whitespace === "show" ? [] : changedSinceApproval(input.chunks, input.approvals)
    .filter(({ chunk }) =>
      nothingShown(input.interdiffs.get(chunk.id) ?? null) && !pathsOf(chunk.files).some(whitespaceSensitive)
    )
    .map(({ chunk }) => ({ chunk: chunk.id, hash: chunk.hash, head: input.head }))

const toApprove = (chunk: Reviewable) => chunk.review._tag !== "Approved"

export const allApproved = (chunks: ReadonlyArray<Reviewable>) => chunks.length > 0 && !chunks.some(toApprove)

export const progress = (chunks: ReadonlyArray<Reviewable>) => ({
  approved: chunks.filter((chunk) => !toApprove(chunk)).length,
  total: chunks.length
})

export const firstToApprove = (chunks: ReadonlyArray<Reviewable>): ChunkId | undefined =>
  (chunks.find(toApprove) ?? chunks[0])?.id

export const nextToApprove = (chunks: ReadonlyArray<Reviewable>, current: ChunkId): ChunkId | undefined => {
  const index = chunks.findIndex((chunk) => chunk.id === current)
  const after = [...chunks.slice(index + 1), ...chunks.slice(0, Math.max(index, 0))]
  return after.find((chunk) => chunk.id !== current && toApprove(chunk))?.id
}

export const Send = Schema.Struct({
  id: SendId,
  head: CommitSha,
  content: ContentHash,
  summary: Schema.NullOr(Schema.String)
})
export type Send = typeof Send.Type

export const ReviewFacts = Schema.Struct({
  approvals: Schema.Array(Approval),
  comments: Schema.Array(Comment),
  replies: Schema.Array(Reply),
  resolved: Schema.Array(CommentId),
  outdated: Schema.Array(CommentId),
  handed: Schema.Array(Handed),
  session: Schema.NullOr(SessionFacts),
  shipped: Schema.Array(Shipped),
  pushes: Schema.Array(Pushed),
  described: Schema.Array(ShipId),
  lastVisit: Schema.NullOr(Page)
})
export type ReviewFacts = typeof ReviewFacts.Type

export const commitsIn = (facts: ReviewFacts): ReadonlyArray<CommitSha> => [
  ...facts.approvals.map((approval) => approval.head),
  ...facts.comments.map((comment) => comment.commit),
  ...facts.replies.flatMap((reply) => {
    const fix = fixOf(reply)
    return fix === null ? [] : [fix.since, fix.commit]
  }),
  ...facts.handed.map((handing) => handing.head),
  ...facts.pushes.flatMap((push) => [push.commit, push.on])
]
