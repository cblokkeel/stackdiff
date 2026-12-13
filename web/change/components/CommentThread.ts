import { Effect, Layer, Schema } from "effect"
import { Command, Component, Mount, UiSchema } from "effect/ui"
import { Html, HtmlKeyboard } from "effect/ui/html"
import { ChangeAt } from "../../../src/domain/review"
import {
  type CommentState,
  CommentView,
  fixPathsOf,
  isOpen,
  type LineRange,
  placeOf,
  type Reply,
  shownIn
} from "../../../src/domain/comments"
import { CommentId, type CommitSha, EventId, ReplyId } from "../../../src/domain/ids"
import { Button } from "../../kit/Button"
import { twoDigits } from "../../kit/ChunkRow"
import { CommentCard } from "../../kit/CommentCard"
import { Tag } from "../../kit/Tag"
import { ThreadFooter, type ThreadStatus } from "../../kit/ThreadFooter"
import { ThreadReply } from "../../kit/ThreadReply"
import { AppRoute, fixHref } from "../../routes"
import { ApiClient, settleWrite, WriteFailure } from "../services/ApiClient"
import "./CommentThread.css"
import { JumpTo, JumpToMessage } from "./JumpTo"
import { ShowCard } from "./ShowCard"
import { ThreadFix } from "./ThreadFix"

export const rangeLabel = (range: LineRange) => {
  const lines = range.start === range.end ? `L${range.start}` : `L${range.start}–${range.end}`
  return range.side === "old" ? `old ${lines}` : lines
}

export const clockTime = (millis: number) =>
  new Date(millis).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })

const Resolution = Schema.Literals(["resolve", "unresolve"])

const ThreadFailure = Schema.Literals([...WriteFailure.literals, "CommentSent"])
type ThreadFailure = typeof ThreadFailure.Type

export const CommentThreadMessage = UiSchema.TaggedEnum({
  PressedToggle: {},
  ToggledFix: { reply: ReplyId },
  PressedReply: {},
  MadeReplyId: { id: ReplyId },
  ChangedDraft: { text: Schema.String },
  CancelledReply: {},
  SubmittedReply: {},
  PressedResolution: { resolution: Resolution },
  PressedSendToAgent: {},
  MadeToAgentId: { id: EventId },
  SucceededSendToAgent: {},
  SucceededReply: {},
  SucceededResolution: {},
  PressedDelete: {},
  SucceededDelete: {},
  FailedWrite: { failure: ThreadFailure },
  ReachedCard: {}
})
type CommentThreadMessage = typeof CommentThreadMessage.Type

const failed = (failure: ThreadFailure) => CommentThreadMessage.FailedWrite({ failure })

export class ReplyToComment extends Command.Service<ReplyToComment>()("stackdiff/web/change/ReplyToComment", {
  args: { comment: CommentId, change: ChangeAt, id: ReplyId, body: Schema.String },
  success: CommentThreadMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ comment, ...payload }) =>
      api.change.reply({ params: { comment }, payload }).pipe(
        settleWrite<CommentThreadMessage>({ saved: CommentThreadMessage.SucceededReply(), failed })
      )
  }))
}

export const NewReplyId = Command.make(
  "NewReplyId",
  {},
  () => Effect.sync(() => CommentThreadMessage.MadeReplyId({ id: ReplyId.make(crypto.randomUUID()) }))
)

export class SetResolution extends Command.Service<SetResolution>()("stackdiff/web/change/SetResolution", {
  args: { comment: CommentId, change: ChangeAt, resolution: Resolution },
  success: CommentThreadMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ comment, change, resolution }) =>
      api.change[resolution]({ params: { comment }, payload: { change } }).pipe(
        settleWrite<CommentThreadMessage>({ saved: CommentThreadMessage.SucceededResolution(), failed })
      )
  }))
}

export class SendToAgent extends Command.Service<SendToAgent>()("stackdiff/web/change/SendToAgent", {
  args: { comment: CommentId, change: ChangeAt, id: EventId },
  success: CommentThreadMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ comment, ...payload }) =>
      api.change.sendToAgent({ params: { comment }, payload }).pipe(
        settleWrite<CommentThreadMessage>({ saved: CommentThreadMessage.SucceededSendToAgent(), failed })
      )
  }))
}

export class DeleteComment extends Command.Service<DeleteComment>()("stackdiff/web/change/DeleteComment", {
  args: { comment: CommentId, change: ChangeAt },
  success: CommentThreadMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ comment, change }) =>
      api.change.deleteComment({ params: { comment }, payload: { change } }).pipe(
        Effect.catchTag("CommentNotFound", () => Effect.void),
        Effect.catchTag("CommentSent", () => Effect.succeed(failed("CommentSent"))),
        settleWrite<CommentThreadMessage>({ saved: CommentThreadMessage.SucceededDelete(), failed })
      )
  }))
}

export const NewToAgentId = Command.make(
  "NewToAgentId",
  {},
  () => Effect.sync(() => CommentThreadMessage.MadeToAgentId({ id: EventId.make(crypto.randomUUID()) }))
)

const openHint = (comment: CommentView, agent: string | null) => {
  if (agent === null) return "Saved on this machine. Resolve it once it's addressed."
  return comment.unsent
    ? `Goes to ${agent} with your next send, or send it now.`
    : `${agent} replied. Resolve it, or reply to send it back.`
}

const footerOf = (
  comment: CommentView,
  agent: string | null
): { readonly status: ThreadStatus; readonly label: string; readonly hint: string } => {
  const { state } = comment
  switch (state._tag) {
    case "Open":
      return { status: "open", label: "Open", hint: openHint(comment, agent) }
    case "Sent":
      return {
        status: "sent",
        label: "Sent to agent",
        hint: agent === null
          ? "Sent to the agent before its session ended."
          : `Handed to ${agent}. A reply goes out with your next send.`
      }
    case "Asked":
      return {
        status: "sent",
        label: "Agent asked",
        hint: agent === null
          ? "The agent asked before its session ended."
          : `${agent} asked. Your reply goes to it at once.`
      }
    case "Addressed":
      return { status: "addressed", label: "Addressed", hint: "Check the change, then resolve. A reply reopens it for the agent." }
    case "Outdated":
      return { status: "resolved", label: "Outdated", hint: "Its lines changed or went away. It stays here and won't reopen." }
    case "Resolved":
      return { status: "resolved", label: "Resolved", hint: "You resolved it." }
  }
}

const initialsOf = (name: string) =>
  name.split(/\s+/).filter((word) => word !== "").map((word) => word[0]?.toUpperCase()).join("").slice(0, 2)

const fixSiteLink = (comment: CommentView, commit: CommitSha) => {
  const site = comment.fixedIn.find((candidate) => candidate.commit === commit)
  return site === undefined
    ? undefined
    : { label: twoDigits(site.num), href: AppRoute.Chunk.href({ params: { id: site.chunk } }) }
}

const ReplyRow = <M>(h: Html.H<M>, comment: CommentView, reply: Reply) => {
  const time = clockTime(reply.createdAt)
  if (reply.author._tag === "You") {
    return ThreadReply(h, { role: "reviewer", initials: "Y", author: "You", time, body: reply.body })
  }
  const { name, reply: kind } = reply.author
  return ThreadReply(h, {
    role: "agent",
    initials: initialsOf(name),
    author: name,
    time,
    body: reply.body,
    commit: kind._tag === "Fix" ? kind.commit.slice(0, 7) : undefined,
    fixedIn: kind._tag === "Fix" ? fixSiteLink(comment, kind.commit) : undefined
  })
}

const FixUnder = (h: Html.H<CommentThreadMessage>, comment: CommentView, reply: Reply, fixes: {
  readonly opened: ReadonlyArray<ReplyId>
  readonly shown: ReadonlyArray<ReplyId>
}) => {
  const size = comment.fixes.find((candidate) => candidate.reply === reply.id)
  return size !== undefined &&
    ThreadFix(h, {
      size,
      paths: fixPathsOf(comment),
      opened: fixes.opened.includes(reply.id),
      shown: fixes.shown.includes(reply.id),
      toggle: CommentThreadMessage.ToggledFix({ reply: reply.id }),
      wholeHref: fixHref(shownIn(comment), reply.id)
    })
}

const failureNote = {
  ChangeMoved: "The branch changed before this was saved. Nothing was saved.",
  Unsaved: "Couldn't save. Try again.",
  CommentSent: "It went to the agent, so you can't delete it now. Resolve it instead."
} satisfies Record<ThreadFailure, string>

const collapses = (state: CommentState) => !isOpen(state)

const ReplyBox = <M>(h: Html.H<M>, draft: string, messages: {
  readonly change: (text: string) => M
  readonly cancel: M
  readonly submit: M
}) =>
  h.form.class("thread-reply").on("submit", messages.submit).children(
    h.textarea.class("thread-input").attr("aria-label", "Reply").attr("placeholder", "Reply…").attr("rows", "2")
      .value(draft)
      .on("input", ({ value }) => messages.change(value))
      .on(
        "keydown",
        HtmlKeyboard.shortcuts([
          { key: "Escape", message: messages.cancel, whileTyping: true },
          { key: "Enter", mod: true, message: messages.submit, whileTyping: true }
        ])
      ),
    h.div.class("thread-reply-actions").children(
      Button(h, { tone: "ghost", label: "Cancel", kbd: "Esc", onClick: messages.cancel }),
      h.button.class("btn").attr("type", "submit").attr("data-tone", "primary").children(
        h.span.class("btn-label").children("Reply"),
        h.span.class("btn-kbd").attr("aria-hidden", "true").children("⌘↵")
      )
    )
  )

export const CommentThreadNoDeps = Html.component({
  name: "CommentThread",
  props: Schema.Struct({ comment: CommentView, change: ChangeAt, agent: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({
    expanded: Schema.Boolean,
    replying: Schema.Boolean,
    replyId: Schema.NullOr(ReplyId),
    toAgentId: Schema.NullOr(EventId),
    draft: Schema.String,
    deleting: Schema.Boolean,
    failed: Schema.NullOr(ThreadFailure),
    fixesOpened: Schema.Array(ReplyId),
    fixesShown: Schema.Array(ReplyId)
  }),
  message: CommentThreadMessage,
  reads: { jump: { provider: JumpTo, optional: true } }
}).make({
  init: () => ({
    expanded: false,
    replying: false,
    replyId: null,
    toAgentId: null,
    draft: "",
    deleting: false,
    failed: null,
    fixesOpened: [],
    fixesShown: []
  }),
  update: {
    PressedToggle: ($) => $.evolve({ expanded: !$.model.expanded }),
    ToggledFix: ($, { reply }) =>
      $.evolve({
        fixesOpened: $.model.fixesOpened.includes(reply) ? $.model.fixesOpened : [...$.model.fixesOpened, reply],
        fixesShown: $.model.fixesShown.includes(reply)
          ? $.model.fixesShown.filter((shown) => shown !== reply)
          : [...$.model.fixesShown, reply]
      }),
    PressedReply: ($) => $.evolve({ replying: true, failed: null }).run(NewReplyId.make()),
    MadeReplyId: ($, { id }) => $.evolve({ replyId: id }),
    ChangedDraft: ($, { text }) => $.evolve({ draft: text }),
    CancelledReply: ($) => $.evolve({ replying: false, replyId: null, draft: "" }),
    SubmittedReply: ($) => {
      const { replyId } = $.model
      const body = $.model.draft.trim()
      if (body === "" || replyId === null) return $.model
      return $.evolve({ failed: null }).run(
        ReplyToComment.make({ comment: $.props.comment.id, change: $.props.change, id: replyId, body })
      )
    },
    PressedResolution: ($, { resolution }) =>
      $.evolve({ failed: null }).run(
        SetResolution.make({ comment: $.props.comment.id, change: $.props.change, resolution })
      ),
    PressedSendToAgent: ($) => {
      const id = $.model.toAgentId
      if (id === null) return $.evolve({ failed: null }).run(NewToAgentId.make())
      return $.evolve({ failed: null }).run(SendToAgent.make({ comment: $.props.comment.id, change: $.props.change, id }))
    },
    MadeToAgentId: ($, { id }) =>
      $.evolve({ toAgentId: id }).run(SendToAgent.make({ comment: $.props.comment.id, change: $.props.change, id })),
    SucceededSendToAgent: ($) => $.evolve({ toAgentId: null }),
    SucceededReply: ($) => $.evolve({ replying: false, replyId: null, draft: "" }),
    SucceededResolution: ($) => $.evolve({ expanded: false }),
    PressedDelete: ($) =>
      $.evolve({ deleting: true, failed: null }).run(DeleteComment.make({ comment: $.props.comment.id, change: $.props.change })),
    SucceededDelete: ($) => $.evolve({ deleting: false }),
    FailedWrite: ($, { failure }) => $.evolve({ deleting: false, failed: failure }),
    ReachedCard: ($) =>
      $.evolve({ expanded: true }).send(JumpTo, JumpToMessage.ReachedThread({ thread: $.props.comment.id }))
  },
  view: (h, model) => {
    const { comment, agent } = h.props
    const status = footerOf(comment, agent)
    const range = rangeLabel(placeOf(comment.state)?.range ?? comment.range)
    const jump = h.reads.jump?.thread === comment.id ? h.reads.jump : undefined
    const folds = collapses(comment.state)
    const open = !folds || model.expanded || jump !== undefined
    const resolved = comment.state._tag === "Resolved"
    const article = h.article.class("thread").attr("aria-label", `Comment on ${range}`)
    const card = jump === undefined
      ? article
      : article.onMount(ShowCard({ jump: jump.count }).pipe(Mount.map(() => CommentThreadMessage.ReachedCard())))
    return card.children(
      folds &&
        h.button.class("thread-toggle").attr("type", "button").attr("aria-expanded", `${open}`)
          .attr("title", open ? "Hide this comment" : "Show this comment")
          .on("click", CommentThreadMessage.PressedToggle())
          .children(
            h.span.class("thread-toggle-chev").attr("aria-hidden", "true"),
            Tag(h, { tone: "neutral", label: status.label }),
            h.span.class("thread-toggle-range").children(range),
            h.span.class("thread-toggle-body").children(comment.body)
          ),
      open && h.div.class("thread-body").children(
        CommentCard(h, {
          initials: "Y",
          author: "You",
          time: clockTime(comment.createdAt),
          range,
          body: comment.body
        }),
        comment.state._tag === "Outdated" &&
          h.div.class("thread-written").children(
            h.p.class("thread-written-note").children(
              `Written on ${comment.commit.slice(0, 7)}, ${rangeLabel(comment.range)} of ${comment.path}:`
            ),
            h.pre.class("thread-written-lines").children(comment.lines.join("\n"))
          ),
        comment.replies.map((reply) =>
          h.div.key(reply.id).children(
            ReplyRow(h, comment, reply),
            FixUnder(h, comment, reply, { opened: model.fixesOpened, shown: model.fixesShown })
          )
        ),
        model.replying &&
          ReplyBox(h, model.draft, {
            change: (text) => CommentThreadMessage.ChangedDraft({ text }),
            cancel: CommentThreadMessage.CancelledReply(),
            submit: CommentThreadMessage.SubmittedReply()
          }),
        ThreadFooter(h, {
          ...status,
          actions: [
            !model.replying && Button(h, { tone: "ghost", label: "Reply", onClick: CommentThreadMessage.PressedReply() }),
            agent !== null && comment.unsent &&
              Button(h, { tone: "ghost", label: "Send to agent", onClick: CommentThreadMessage.PressedSendToAgent() }),
            comment.deletable && !resolved
              ? Button(h, { tone: "secondary", label: "Delete", busy: model.deleting, onClick: CommentThreadMessage.PressedDelete() })
              : Button(h, {
                tone: "secondary",
                label: resolved ? "Unresolve" : "Resolve",
                onClick: CommentThreadMessage.PressedResolution({ resolution: resolved ? "unresolve" : "resolve" })
              })
          ]
        }),
        model.failed !== null && h.p.class("thread-error").attr("role", "alert").children(failureNote[model.failed])
      )
    )
  }
})

export const CommentThread = CommentThreadNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(ReplyToComment.layer, SetResolution.layer, SendToAgent.layer, DeleteComment.layer).pipe(
      Layer.provide(ApiClient.layer)
    )
  )
)
