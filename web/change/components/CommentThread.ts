import { Effect, Layer, Schema } from "effect"
import { Command, Component, UiSchema } from "effect/ui"
import { Html, HtmlKeyboard } from "effect/ui/html"
import { ChangeAt } from "../../../src/domain/review"
import { type CommentState, CommentView, isOpen, type LineRange, placeOf } from "../../../src/domain/comments"
import { CommentId, ReplyId } from "../../../src/domain/ids"
import { Button } from "../../kit/Button"
import { CommentCard } from "../../kit/CommentCard"
import { Tag } from "../../kit/Tag"
import { ThreadFooter, type ThreadStatus } from "../../kit/ThreadFooter"
import { ThreadReply } from "../../kit/ThreadReply"
import { ApiClient, settleWrite, WriteFailure } from "../services/ApiClient"
import "./CommentThread.css"

export const rangeLabel = (range: LineRange) => {
  const lines = range.start === range.end ? `L${range.start}` : `L${range.start}–${range.end}`
  return range.side === "old" ? `old ${lines}` : lines
}

const clockTime = (millis: number) =>
  new Date(millis).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })

const Resolution = Schema.Literals(["resolve", "unresolve"])

export const CommentThreadMessage = UiSchema.TaggedEnum({
  PressedToggle: {},
  PressedReply: {},
  MadeReplyId: { id: ReplyId },
  ChangedDraft: { text: Schema.String },
  CancelledReply: {},
  SubmittedReply: {},
  PressedResolution: { resolution: Resolution },
  SucceededReply: {},
  SucceededResolution: {},
  FailedWrite: { failure: WriteFailure }
})
type CommentThreadMessage = typeof CommentThreadMessage.Type

const failed = (failure: WriteFailure) => CommentThreadMessage.FailedWrite({ failure })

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

const statusOf = {
  Open: { status: "open", label: "Open", hint: "Saved on this machine. Resolve it once it's addressed." },
  Sent: { status: "sent", label: "Sent to agent", hint: "The agent has it. A reply goes out with your next send." },
  Asked: { status: "sent", label: "Agent asked", hint: "Your reply goes to the agent at once." },
  Addressed: { status: "addressed", label: "Addressed", hint: "Check the change, then resolve. A reply reopens it for the agent." },
  Outdated: { status: "resolved", label: "Outdated", hint: "Its lines changed or went away. It stays here and won't reopen." },
  Resolved: { status: "resolved", label: "Resolved", hint: "You resolved it." }
} as const satisfies Record<CommentState["_tag"], { status: ThreadStatus; label: string; hint: string }>

const failureNote = {
  ChangeMoved: "The branch changed before this was saved. Nothing was saved.",
  Unsaved: "Couldn't save. Try again."
} satisfies Record<WriteFailure, string>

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
  props: Schema.Struct({ comment: CommentView, change: ChangeAt }),
  model: Schema.Struct({
    expanded: Schema.Boolean,
    replying: Schema.Boolean,
    replyId: Schema.NullOr(ReplyId),
    draft: Schema.String,
    failed: Schema.NullOr(WriteFailure)
  }),
  message: CommentThreadMessage
}).make({
  init: () => ({ expanded: false, replying: false, replyId: null, draft: "", failed: null }),
  update: {
    PressedToggle: ($) => $.evolve({ expanded: !$.model.expanded }),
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
    SucceededReply: ($) => $.evolve({ replying: false, replyId: null, draft: "" }),
    SucceededResolution: ($) => $.evolve({ expanded: false }),
    FailedWrite: ($, { failure }) => $.evolve({ failed: failure })
  },
  view: (h, model) => {
    const { comment } = h.props
    const status = statusOf[comment.state._tag]
    const range = rangeLabel(placeOf(comment.state)?.range ?? comment.range)
    if (collapses(comment.state) && !model.expanded) {
      return h.button.class("thread-collapsed").attr("type", "button").attr("aria-expanded", "false")
        .on("click", CommentThreadMessage.PressedToggle())
        .children(
          Tag(h, { tone: "neutral", label: status.label }),
          h.span.class("thread-collapsed-range").children(range),
          h.span.class("thread-collapsed-body").children(comment.body),
          h.span.class("thread-collapsed-show").children("Show")
        )
    }
    const resolved = comment.state._tag === "Resolved"
    return h.article.class("thread").attr("aria-label", `Comment on ${range}`).children(
      CommentCard(h, { initials: "Y", author: "You", time: clockTime(comment.createdAt), range, body: comment.body }),
      comment.state._tag === "Outdated" &&
        h.div.class("thread-written").children(
          h.p.class("thread-written-note").children(
            `Written on ${comment.commit.slice(0, 7)}, ${rangeLabel(comment.range)} of ${comment.path}:`
          ),
          h.pre.class("thread-written-lines").children(comment.lines.join("\n"))
        ),
      comment.replies.map((reply) =>
        h.div.key(reply.id).children(
          ThreadReply(h, { role: "reviewer", initials: "Y", author: "You", time: clockTime(reply.createdAt), body: reply.body })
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
          collapses(comment.state) && Button(h, { tone: "ghost", label: "Hide", onClick: CommentThreadMessage.PressedToggle() }),
          !model.replying && Button(h, { tone: "ghost", label: "Reply", onClick: CommentThreadMessage.PressedReply() }),
          Button(h, {
            tone: "secondary",
            label: resolved ? "Unresolve" : "Resolve",
            onClick: CommentThreadMessage.PressedResolution({ resolution: resolved ? "unresolve" : "resolve" })
          })
        ]
      }),
      model.failed !== null && h.p.class("thread-error").attr("role", "alert").children(failureNote[model.failed])
    )
  }
})

export const CommentThread = CommentThreadNoDeps.pipe(
  Component.provide(Layer.mergeAll(ReplyToComment.layer, SetResolution.layer).pipe(Layer.provide(ApiClient.layer)))
)
