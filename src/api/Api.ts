import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { AgentReply, Anchor } from "../domain/comments"
import { FileDiff } from "../domain/diff"
import { ApprovalId, ChunkId, CommentId, CommitSha, ContentHash, EventId, PlanId, ReplyId, SendId, SessionId } from "../domain/ids"
import { Plan, PlanProblem } from "../domain/plan"
import { Change, ChangeAt, DiffSettings } from "../domain/review"
import { SessionEvent, SessionView } from "../domain/session"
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

export class SessionEnded extends Schema.TaggedError<SessionEnded>()("SessionEnded", {}, { httpApiStatus: 410 }) {}

export class CommentResolved extends Schema.TaggedError<CommentResolved>()("CommentResolved", {
  comment: CommentId
}, { httpApiStatus: 409 }) {}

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

export const OpenSession = Schema.Struct({ change: ChangeAt, agent: Text })
export type OpenSession = typeof OpenSession.Type

export const OpenedSession = Schema.Struct({ session: SessionId, chunks: Schema.Int })

export const WaitForEvents = Schema.Struct({ change: Change, timeout: Schema.Int.check(Schema.isGreaterThan(0)) })
export type WaitForEvents = typeof WaitForEvents.Type

export const WriteAgentReply = Schema.Struct({ change: Change, id: ReplyId, body: Text, reply: AgentReply })
export type WriteAgentReply = typeof WriteAgentReply.Type

export const WriteToAgent = Schema.Struct({ change: ChangeAt, id: EventId })
export type WriteToAgent = typeof WriteToAgent.Type

export const CloseSession = Schema.Struct({ change: ChangeAt, id: EventId, by: Schema.Literals(["agent", "reviewer"]) })
export type CloseSession = typeof CloseSession.Type

export const CommentCounts = Schema.Struct({ open: Schema.Int, sent: Schema.Int, addressed: Schema.Int })

export const SessionStatus = Schema.Struct({ session: Schema.NullOr(SessionView), head: CommitSha, comments: CommentCounts })
export type SessionStatus = typeof SessionStatus.Type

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
    HttpApiEndpoint.post("plan", "/plans", { payload: WritePlan, error: [ChangeMoved, PlanRefused] }),
    HttpApiEndpoint.post("sendToAgent", "/comments/:comment/send", {
      params: { comment: CommentId },
      payload: WriteToAgent,
      error: [ChangeMoved, CommentNotFound, SessionEnded]
    })
  )
{}

class SessionGroup extends HttpApiGroup.make("session")
  .add(
    HttpApiEndpoint.post("open", "/session/open", { payload: OpenSession, success: OpenedSession, error: ChangeMoved }),
    HttpApiEndpoint.post("wait", "/session/wait", {
      payload: WaitForEvents,
      success: Schema.Struct({ events: Schema.Array(SessionEvent) }),
      error: [ChangeMoved, SessionEnded]
    }),
    HttpApiEndpoint.post("reply", "/session/comments/:comment/replies", {
      params: { comment: CommentId },
      payload: WriteAgentReply,
      error: [ChangeMoved, SessionEnded, CommentNotFound, CommentResolved]
    }),
    HttpApiEndpoint.get("status", "/session/status", { success: SessionStatus }),
    HttpApiEndpoint.post("close", "/session/close", { payload: CloseSession, error: ChangeMoved })
  )
{}

class SystemGroup extends HttpApiGroup.make("system")
  .add(
    HttpApiEndpoint.get("health", "/health", {
      success: Schema.Struct({ version: Schema.String })
    })
  )
{}

export class Api extends HttpApi.make("stackdiff").add(ChangeGroup).add(SessionGroup).add(SystemGroup).prefix("/api") {}
