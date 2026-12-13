import { Schema } from "effect"
import { type CommentView, type LineRange, placeOf, type Quote, Side } from "./comments"
import { ChunkId, CommentId, CommitSha, EventId, FilePath, MessageId, SessionId } from "./ids"
import { LineSpan } from "./plan"
import { PrToDescribe } from "./ship"

const EventReply = Schema.Struct({ from: Schema.Literals(["you", "agent"]), body: Schema.String })

const EventCode = Schema.Struct({ file: FilePath, side: Side, lines: LineSpan, code: Schema.Array(Schema.String) })
type EventCode = typeof EventCode.Type

const EventComment = Schema.Struct({
  id: CommentId,
  chunk: ChunkId,
  ...EventCode.fields,
  body: Schema.String,
  replies: Schema.Array(EventReply)
})
type EventComment = typeof EventComment.Type

const sent = { id: EventId, session: SessionId }

export const SessionEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("review_comments"),
    ...sent,
    summary: Schema.NullOr(Schema.String),
    comments: Schema.Array(EventComment)
  }),
  Schema.Struct({ type: Schema.Literal("comment"), ...sent, comment: EventComment }),
  Schema.Struct({ type: Schema.Literal("answer"), ...sent, comment: CommentId, body: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("chat"),
    ...sent,
    message: MessageId,
    chunk: Schema.NullOr(ChunkId),
    quote: Schema.NullOr(EventCode),
    body: Schema.String
  }),
  Schema.Struct({
    type: Schema.Literal("describe_prs"),
    ...sent,
    instructions: Schema.String,
    template: Schema.NullOr(Schema.String),
    prs: Schema.Array(PrToDescribe)
  }),
  Schema.Struct({ type: Schema.Literal("approved"), ...sent, head: CommitSha }),
  Schema.Struct({ type: Schema.Literal("closed"), ...sent })
])
export type SessionEvent = typeof SessionEvent.Type

export const SessionEventJson = Schema.fromJsonString(SessionEvent)

export const LoggedEvent = Schema.Struct({ event: SessionEvent, delivered: Schema.Boolean })
export type LoggedEvent = typeof LoggedEvent.Type

export const SessionFacts = Schema.Struct({ id: SessionId, agent: Schema.String, log: Schema.Array(LoggedEvent) })
export type SessionFacts = typeof SessionFacts.Type

export interface Returned {
  readonly last: EventId
  readonly at: number
}

export interface Presence {
  readonly listening: boolean
  readonly returned: Returned | null
}

export const AgentStatus = Schema.Union([
  Schema.TaggedStruct("Waiting", {}),
  Schema.TaggedStruct("Working", { comments: Schema.Int, messages: Schema.Int, since: Schema.Int }),
  Schema.TaggedStruct("Offline", { queued: Schema.Int }),
  Schema.TaggedStruct("Ended", {})
])
export type AgentStatus = typeof AgentStatus.Type

export const SessionView = Schema.Struct({ id: SessionId, agent: Schema.String, status: AgentStatus })
export type SessionView = typeof SessionView.Type

const ends = (event: SessionEvent) => event.type === "approved" || event.type === "closed"

export const ended = (session: SessionFacts) => session.log.some(({ event }) => ends(event))

export const pending = (session: SessionFacts): ReadonlyArray<SessionEvent> =>
  session.log.filter(({ delivered }) => !delivered).map(({ event }) => event)

export const upTo = (session: SessionFacts, last: EventId): ReadonlyArray<SessionEvent> => {
  const events = pending(session)
  const index = events.findIndex((event) => event.id === last)
  return index === -1 ? [] : events.slice(0, index + 1)
}

const commentsIn = (event: SessionEvent) => {
  switch (event.type) {
    case "review_comments":
      return event.comments.length
    case "comment":
    case "answer":
      return 1
    case "chat":
    case "describe_prs":
    case "approved":
    case "closed":
      return 0
  }
}

export const agentStatus = (session: SessionFacts, presence: Presence): AgentStatus => {
  if (ended(session)) return { _tag: "Ended" }
  if (presence.listening) return { _tag: "Waiting" }
  const { returned } = presence
  const working = returned === null ? [] : upTo(session, returned.last)
  if (returned === null || working.length === 0) return { _tag: "Offline", queued: pending(session).length }
  return {
    _tag: "Working",
    comments: working.reduce((sum, event) => sum + commentsIn(event), 0),
    messages: working.filter((event) => event.type === "chat").length,
    since: returned.at
  }
}

export const sessionView = (session: SessionFacts, presence: Presence): SessionView => ({
  id: session.id,
  agent: session.agent,
  status: agentStatus(session, presence)
})

const eventCode = (file: FilePath, { side, start, end }: LineRange, code: ReadonlyArray<string>): EventCode => ({
  file,
  side,
  lines: { start, end },
  code
})

export const eventQuote = (quote: Quote): EventCode => eventCode(quote.path, quote.range, quote.lines)

export const eventComment = (comment: CommentView, code: ReadonlyArray<string> | null): EventComment => {
  const place = placeOf(comment.state)
  return {
    id: comment.id,
    chunk: place?.chunk ?? comment.chunk,
    ...eventCode(place?.path ?? comment.path, place?.range ?? comment.range, code ?? comment.lines),
    body: comment.body,
    replies: comment.replies.map((reply) => ({ from: reply.author._tag === "You" ? "you" : "agent", body: reply.body }))
  }
}

export const commentCounts = (comments: ReadonlyArray<CommentView>) => {
  const count = (...tags: ReadonlyArray<CommentView["state"]["_tag"]>) =>
    comments.filter((comment) => tags.includes(comment.state._tag)).length
  return { open: count("Open", "Asked"), sent: count("Sent"), addressed: count("Addressed") }
}
