import { Effect, Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { Anchor, ReplyKind } from "../domain/comments"
import { ChunkFile } from "../domain/diff"
import {
  ChunkId,
  CommentId,
  CommitSha,
  ContentHash,
  EventId,
  MessageId,
  PlanId,
  PrNumber,
  PushId,
  ReplyId,
  SendId,
  SessionId,
  ShipId
} from "../domain/ids"
import { Plan, PlanProblem } from "../domain/plan"
import { Change, ChangeAt, DiffSettings, Page } from "../domain/review"
import { SessionEvent, SessionView } from "../domain/session"
import { PrActionFailed, ShipSettings, StackToolSetting, ToolChoices } from "../domain/ship"
import { ChangeView } from "../domain/view"

export class ChunkNotFound extends Schema.TaggedError<ChunkNotFound>()("ChunkNotFound", {
  hash: ContentHash,
  head: CommitSha
}, { httpApiStatus: 404 }) {}

export class ChangeMoved extends Schema.TaggedError<ChangeMoved>()("ChangeMoved", {
  current: Change
}, { httpApiStatus: 409 }) {}

export class RangeNotInChunk extends Schema.TaggedError<RangeNotInChunk>()("RangeNotInChunk", {}, { httpApiStatus: 400 }) {}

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

export class CommentSent extends Schema.TaggedError<CommentSent>()("CommentSent", {
  comment: CommentId
}, { httpApiStatus: 409 }) {}

export class ReviewLocked extends Schema.TaggedError<ReviewLocked>()("ReviewLocked", {
  reason: Schema.String
}, { httpApiStatus: 409 }) {}

export class MessageNotFound extends Schema.TaggedError<MessageNotFound>()("MessageNotFound", {
  message: MessageId
}, { httpApiStatus: 404 }) {}

export class PrNotFound extends Schema.TaggedError<PrNotFound>()("PrNotFound", {
  number: PrNumber
}, { httpApiStatus: 404 }) {}

export class FixNotFound extends Schema.TaggedError<FixNotFound>()("FixNotFound", {
  reply: ReplyId
}, { httpApiStatus: 404 }) {}

export class BadSelection extends Schema.TaggedError<BadSelection>()("BadSelection", {}, { httpApiStatus: 400 }) {}

export class ShipBlocked extends Schema.TaggedError<ShipBlocked>()("ShipBlocked", {
  reason: Schema.String
}, { httpApiStatus: 409 }) {}

const Text = Schema.String.check(Schema.isMinLength(1))

export const WriteComment = Schema.Struct({ change: ChangeAt, id: CommentId, chunk: ChunkId, ...Anchor.fields, body: Text })
export type WriteComment = typeof WriteComment.Type

export const WriteReply = Schema.Struct({ change: ChangeAt, id: ReplyId, body: Text })
export type WriteReply = typeof WriteReply.Type

export const WriteSend = Schema.Struct({
  change: ChangeAt,
  id: SendId,
  summary: Schema.NullOr(Text),
  chunk: Schema.NullOr(ChunkId).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)))
})
export type WriteSend = typeof WriteSend.Type

export const WriteApproval = Schema.Struct({ change: ChangeAt, chunk: ChunkId, hash: ContentHash })
export type WriteApproval = typeof WriteApproval.Type

export const WriteVisit = Schema.Struct({ change: ChangeAt, page: Page })
export type WriteVisit = typeof WriteVisit.Type

export const WriteUnapproval = Schema.Struct({ change: ChangeAt, chunk: ChunkId })
export type WriteUnapproval = typeof WriteUnapproval.Type

export const WritePlan = Schema.Struct({ change: Change, id: PlanId, plan: Plan })
export type WritePlan = typeof WritePlan.Type

export const OpenSession = Schema.Struct({ change: Change, agent: Text })
export type OpenSession = typeof OpenSession.Type

const OpenedSession = Schema.Struct({ session: SessionId, chunks: Schema.Int })

export const WaitForEvents = Schema.Struct({ change: Change, timeout: Schema.Int.check(Schema.isGreaterThan(0)) })
export type WaitForEvents = typeof WaitForEvents.Type

export const WriteAgentReply = Schema.Struct({ change: Change, id: ReplyId, body: Text, kind: ReplyKind })
export type WriteAgentReply = typeof WriteAgentReply.Type

export const WriteChat = Schema.Struct({
  change: ChangeAt,
  id: MessageId,
  on: Page,
  about: Schema.NullOr(Anchor).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  body: Text
})
export type WriteChat = typeof WriteChat.Type

export const WriteChatAnswer = Schema.Struct({ change: Change, id: MessageId, body: Text })
export type WriteChatAnswer = typeof WriteChatAnswer.Type

export const WriteDescription = Schema.Struct({ change: Change, body: Text })
export type WriteDescription = typeof WriteDescription.Type

export const WriteToAgent = Schema.Struct({ change: ChangeAt, id: EventId })
export type WriteToAgent = typeof WriteToAgent.Type

export const CloseSession = Schema.Struct({ change: Change, id: EventId, by: Schema.Literals(["agent", "reviewer"]) })
export type CloseSession = typeof CloseSession.Type

export const WriteShip = Schema.Struct({
  change: ChangeAt,
  id: ShipId,
  chunks: Schema.NonEmptyArray(ChunkId),
  settings: ShipSettings
})
export type WriteShip = typeof WriteShip.Type

const OpenedPr = Schema.Struct({ number: PrNumber, url: Schema.String })

export const WritePush = Schema.Struct({ change: ChangeAt, id: PushId })
export type WritePush = typeof WritePush.Type

export const ShipSettingsView = Schema.Struct({ settings: ShipSettings, ...ToolChoices.fields })
export type ShipSettingsView = typeof ShipSettingsView.Type

const CommentCounts = Schema.Struct({ open: Schema.Int, sent: Schema.Int, addressed: Schema.Int })

export const SessionStatus = Schema.Struct({ session: Schema.NullOr(SessionView), head: CommitSha, comments: CommentCounts })
export type SessionStatus = typeof SessionStatus.Type

const WriteOnComment = Schema.Struct({ change: ChangeAt })

const OnComment = { params: { comment: CommentId }, error: [ChangeMoved, CommentNotFound] }

const PrNumberParam = Schema.NumberFromString.pipe(Schema.decodeTo(PrNumber))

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
      success: Schema.Array(ChunkFile),
      error: ChunkNotFound
    }),
    HttpApiEndpoint.get("fix", "/fixes/:reply", {
      params: { reply: ReplyId },
      success: Schema.Array(ChunkFile),
      error: FixNotFound
    }),
    HttpApiEndpoint.post("approve", "/review/approve", { payload: WriteApproval, error: [ChangeMoved, ReviewLocked] }),
    HttpApiEndpoint.post("unapprove", "/review/unapprove", { payload: WriteUnapproval, error: [ChangeMoved, ReviewLocked] }),
    HttpApiEndpoint.put("setDiffSettings", "/settings/diff", { payload: DiffSettings }),
    HttpApiEndpoint.put("visit", "/review/visit", { payload: WriteVisit, error: ChangeMoved }),
    HttpApiEndpoint.post("comment", "/comments", { payload: WriteComment, error: [ChangeMoved, RangeNotInChunk] }),
    HttpApiEndpoint.post("reply", "/comments/:comment/replies", { ...OnComment, payload: WriteReply }),
    HttpApiEndpoint.post("resolve", "/comments/:comment/resolve", { ...OnComment, payload: WriteOnComment }),
    HttpApiEndpoint.post("unresolve", "/comments/:comment/unresolve", { ...OnComment, payload: WriteOnComment }),
    HttpApiEndpoint.post("deleteComment", "/comments/:comment/delete", {
      ...OnComment,
      payload: WriteOnComment,
      error: [ChangeMoved, CommentNotFound, CommentSent]
    }),
    HttpApiEndpoint.post("send", "/review/send", { payload: WriteSend, error: [ChangeMoved, ReviewLocked] }),
    HttpApiEndpoint.post("plan", "/plans", { payload: WritePlan, error: [ChangeMoved, PlanRefused] }),
    HttpApiEndpoint.post("sendToAgent", "/comments/:comment/send", {
      params: { comment: CommentId },
      payload: WriteToAgent,
      error: [ChangeMoved, CommentNotFound, SessionEnded]
    }),
    HttpApiEndpoint.post("chat", "/chat", { payload: WriteChat, error: [ChangeMoved, SessionEnded, RangeNotInChunk] })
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
    HttpApiEndpoint.post("chat", "/session/chat/:message/answers", {
      params: { message: MessageId },
      payload: WriteChatAnswer,
      error: [ChangeMoved, SessionEnded, MessageNotFound]
    }),
    HttpApiEndpoint.put("describe", "/session/prs/:number/description", {
      params: { number: PrNumberParam },
      payload: WriteDescription,
      error: [ChangeMoved, PrNotFound, PrActionFailed]
    }),
    HttpApiEndpoint.get("status", "/session/status", { success: SessionStatus }),
    HttpApiEndpoint.post("close", "/session/close", { payload: CloseSession, error: ChangeMoved })
  )
{}

const OnPr = { params: { number: PrNumberParam }, payload: WritePush }

class PrGroup extends HttpApiGroup.make("prs")
  .add(
    HttpApiEndpoint.post("open", "/prs", {
      payload: WriteShip,
      success: Schema.Array(OpenedPr),
      error: [ChangeMoved, BadSelection, ShipBlocked, PrActionFailed]
    }),
    HttpApiEndpoint.post("push", "/prs/:number/push", { ...OnPr, error: [ChangeMoved, PrNotFound, PrActionFailed] }),
    HttpApiEndpoint.post("retarget", "/prs/:number/retarget", { ...OnPr, error: [ChangeMoved, PrNotFound, PrActionFailed] }),
    HttpApiEndpoint.post("askForDescriptions", "/prs/descriptions/ask", {
      payload: WriteToAgent,
      error: [ChangeMoved, SessionEnded]
    }),
    HttpApiEndpoint.post("refresh", "/prs/refresh", {}),
    HttpApiEndpoint.get("shipSettings", "/settings/ship", { success: ShipSettingsView }),
    HttpApiEndpoint.put("setStackTool", "/settings/stack-tool", { payload: Schema.Struct({ tool: StackToolSetting }), success: ShipSettingsView })
  )
{}

class SystemGroup extends HttpApiGroup.make("system")
  .add(
    HttpApiEndpoint.get("health", "/health", {
      success: Schema.Struct({ version: Schema.String })
    })
  )
{}

export class Api extends HttpApi.make("stackdiff").add(ChangeGroup).add(SessionGroup).add(PrGroup).add(SystemGroup).prefix("/api") {}
