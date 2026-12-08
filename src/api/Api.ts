import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { Anchor } from "../domain/comments"
import { FileDiff } from "../domain/diff"
import { ApprovalId, ChunkId, CommentId, CommitSha, ContentHash, PlanId, ReplyId, SendId } from "../domain/ids"
import { Plan, PlanProblem } from "../domain/plan"
import { Change, ChangeAt, DiffSettings } from "../domain/review"
import { ChangeView } from "../domain/view"

export class ChunkNotFound extends Schema.TaggedError<ChunkNotFound>()("ChunkNotFound", {
  hash: ContentHash,
  head: CommitSha
}, { httpApiStatus: 404 }) {}

export class ChangeMoved extends Schema.TaggedError<ChangeMoved>()("ChangeMoved", {
  current: Change
}, { httpApiStatus: 409 }) {}

export class RangeNotInChunk extends Schema.TaggedError<RangeNotInChunk>()("RangeNotInChunk", {
  chunk: ChunkId
}, { httpApiStatus: 400 }) {}

export class CommentNotFound extends Schema.TaggedError<CommentNotFound>()("CommentNotFound", {
  comment: CommentId
}, { httpApiStatus: 404 }) {}

export class PlanRefused extends Schema.TaggedError<PlanRefused>()("PlanRefused", {
  problems: Schema.Array(PlanProblem)
}, { httpApiStatus: 422 }) {}

const Text = Schema.String.check(Schema.isMinLength(1))
const Summary = Schema.NullOr(Text)

export const WriteComment = Schema.Struct({ change: ChangeAt, id: CommentId, chunk: ChunkId, ...Anchor.fields, body: Text })
export type WriteComment = typeof WriteComment.Type

export const WriteReply = Schema.Struct({ change: ChangeAt, id: ReplyId, body: Text })
export type WriteReply = typeof WriteReply.Type

export const WriteSend = Schema.Struct({ change: ChangeAt, id: SendId, summary: Summary })
export type WriteSend = typeof WriteSend.Type

export const WriteApproval = Schema.Struct({ change: ChangeAt, id: ApprovalId, approved: CommitSha, summary: Summary })
export type WriteApproval = typeof WriteApproval.Type

export const WriteMark = Schema.Struct({ change: ChangeAt, chunk: ChunkId, hash: ContentHash })
export type WriteMark = typeof WriteMark.Type

export const WriteUnmark = Schema.Struct({ change: ChangeAt, chunk: ChunkId })
export type WriteUnmark = typeof WriteUnmark.Type

export const WritePlan = Schema.Struct({ change: ChangeAt, id: PlanId, plan: Plan })
export type WritePlan = typeof WritePlan.Type

const WriteOnComment = Schema.Struct({ change: ChangeAt })

const OnComment = { params: { comment: CommentId }, error: [ChangeMoved, CommentNotFound] }

export const ChunkDiffQuery = Schema.Struct({
  head: CommitSha,
  whitespace: DiffSettings.fields.whitespace,
  since: Schema.optional(CommitSha)
})
export type ChunkDiffQuery = typeof ChunkDiffQuery.Type

class ChangeGroup extends HttpApiGroup.make("change")
  .add(
    HttpApiEndpoint.get("view", "/change/view", {
      success: HttpApiSchema.StreamSse({ data: ChangeView })
    }),
    HttpApiEndpoint.get("chunk", "/chunks/:hash", {
      params: { hash: ContentHash },
      query: ChunkDiffQuery.fields,
      success: Schema.Array(FileDiff),
      error: ChunkNotFound
    }),
    HttpApiEndpoint.post("mark", "/review/mark", { payload: WriteMark, error: ChangeMoved }),
    HttpApiEndpoint.post("unmark", "/review/unmark", { payload: WriteUnmark, error: ChangeMoved }),
    HttpApiEndpoint.put("setDiffSettings", "/settings/diff", { payload: DiffSettings }),
    HttpApiEndpoint.post("comment", "/comments", { payload: WriteComment, error: [ChangeMoved, RangeNotInChunk] }),
    HttpApiEndpoint.post("reply", "/comments/:comment/replies", { ...OnComment, payload: WriteReply }),
    HttpApiEndpoint.post("resolve", "/comments/:comment/resolve", { ...OnComment, payload: WriteOnComment }),
    HttpApiEndpoint.post("unresolve", "/comments/:comment/unresolve", { ...OnComment, payload: WriteOnComment }),
    HttpApiEndpoint.post("send", "/review/send", { payload: WriteSend, error: ChangeMoved }),
    HttpApiEndpoint.post("approve", "/review/approve", { payload: WriteApproval, error: ChangeMoved }),
    HttpApiEndpoint.post("plan", "/plans", { payload: WritePlan, error: [ChangeMoved, PlanRefused] })
  )
{}

class SystemGroup extends HttpApiGroup.make("system")
  .add(
    HttpApiEndpoint.get("health", "/health", {
      success: Schema.Struct({ version: Schema.String })
    })
  )
{}

export class Api extends HttpApi.make("stackdiff").add(ChangeGroup).add(SystemGroup).prefix("/api") {}
