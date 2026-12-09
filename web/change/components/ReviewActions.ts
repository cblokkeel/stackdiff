import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { SendId } from "../../../src/domain/ids"
import { ChangeAt } from "../../../src/domain/review"
import { changeAt, listeningAgent, readOnly } from "../../../src/domain/view"
import { Button } from "../../kit/Button"
import { plural } from "../../kit/ChunkRow"
import { ConfirmDialog } from "../../kit/Dialog"
import { LiveChange } from "../queries/LiveChange"
import { PrActions } from "./PrActions"
import { ApiClient, settleWrite, WriteFailure } from "../services/ApiClient"
import "./ReviewActions.css"

export const ReviewActionsMessage = UiSchema.TaggedEnum({
  PressedSend: {},
  ChangedSummary: { text: Schema.String },
  ConfirmedSend: {},
  ClosedDialog: {},
  MadeSendId: { id: SendId },
  SucceededSend: {},
  FailedWrite: { failure: WriteFailure }
})
type ReviewActionsMessage = typeof ReviewActionsMessage.Type

const failed = (failure: WriteFailure) => ReviewActionsMessage.FailedWrite({ failure })

export class SendComments extends Command.Service<SendComments>()("stackdiff/web/change/SendComments", {
  args: { change: ChangeAt, id: SendId, summary: Schema.NullOr(Schema.String) },
  success: ReviewActionsMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return (payload) =>
      api.change.send({ payload }).pipe(settleWrite<ReviewActionsMessage>({ saved: ReviewActionsMessage.SucceededSend(), failed }))
  }))
}

export const NewSendId = Command.make(
  "NewSendId",
  {},
  () => Effect.sync(() => ReviewActionsMessage.MadeSendId({ id: SendId.make(crypto.randomUUID()) }))
)

const shortSha = (sha: string) => sha.slice(0, 7)

const summaryOf = (text: string) => text.trim() === "" ? null : text.trim()

const failureNote = {
  ChangeMoved: "The branch changed before this was saved. Nothing was saved.",
  Unsaved: "Couldn't save. Try again."
} satisfies Record<WriteFailure, string>

const FailureNote = <M>(h: Html.H<M>, failed: WriteFailure | null) =>
  failed !== null && h.p.class("ra-error").attr("role", "alert").children(failureNote[failed])

export const ReviewActionsNoDeps = Html.component({
  name: "ReviewActions",
  model: Schema.Struct({
    open: Schema.Boolean,
    summary: Schema.String,
    sendId: Schema.NullOr(SendId),
    failed: Schema.NullOr(WriteFailure)
  }),
  message: ReviewActionsMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: ($) => $.set({ open: false, summary: "", sendId: null, failed: null }).run(NewSendId.make()),
  update: ($, message) => {
    const view = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value : undefined
    return ReviewActionsMessage.match(message, {
      PressedSend: () =>
        view === undefined || view.unsent === 0 || readOnly(view) !== null
          ? $.model
          : $.evolve({ open: true, failed: null }),
      ChangedSummary: ({ text }) => $.evolve({ summary: text }),
      ConfirmedSend: () => {
        const id = $.model.sendId
        if (view === undefined || id === null) return $.model
        return $.evolve({ failed: null }).run(
          SendComments.make({ change: changeAt(view), id, summary: summaryOf($.model.summary) })
        )
      },
      ClosedDialog: () => $.evolve({ open: false }),
      MadeSendId: ({ id }) => $.evolve({ sendId: id }),
      SucceededSend: () => $.evolve({ open: false, summary: "", sendId: null }).run(NewSendId.make()),
      FailedWrite: ({ failure }) => $.evolve({ failed: failure })
    })
  },
  subscriptions: () => [HtmlSubscription.shortcuts([{ key: "s", message: ReviewActionsMessage.PressedSend() }])],
  view: (h, model) => {
    if (!AsyncResult.isSuccess(h.queries.change)) return h.div.class("ra")
    const view = h.queries.change.value
    const agent = listeningAgent(view)
    const close = ReviewActionsMessage.ClosedDialog()
    const failure = FailureNote(h, model.failed)
    const locked = readOnly(view)
    return h.div.class("ra").children(
      !model.open && failure,
      locked !== null && h.span.class("ra-locked").attr("title", locked).children("read-only"),
      view.unsent > 0 &&
        Button(h, {
          tone: "secondary",
          label: "Send comments",
          kbd: "S",
          onClick: ReviewActionsMessage.PressedSend(),
          ...(locked === null ? {} : { disabled: locked })
        }),
      PrActions(h, { key: "pr-actions" }),
      ConfirmDialog(h, {
        key: "send",
        open: model.open,
        eyebrow: "Send comments",
        title: `Send ${plural(view.unsent, "open comment", "open comments")}`,
        meta: shortSha(view.head),
        note: agent === null
          ? "No agent session: nothing leaves this machine."
          : `Goes to ${agent} on this machine, when it next listens.`,
        body: [
          h.p.class("ra-text").children(
            "Your review becomes Reviewed with comments until the next commit. The comments stay open as the to-do list."
          ),
          h.label.class("ra-summary").children(
            h.span.class("ra-summary-label").children("Summary (optional)"),
            h.textarea.class("ra-summary-input").attr("rows", "2").value(model.summary).on(
              "input",
              ({ value }) => ReviewActionsMessage.ChangedSummary({ text: value })
            )
          ),
          failure
        ],
        actions: [
          Button(h, { tone: "ghost", label: "Cancel", kbd: "Esc", onClick: close }),
          Button(h, { tone: "primary", label: "Send comments", kbd: "⌘↵", onClick: ReviewActionsMessage.ConfirmedSend() })
        ],
        onSubmit: ReviewActionsMessage.ConfirmedSend(),
        onClose: close
      })
    )
  }
})

export const ReviewActions = ReviewActionsNoDeps.pipe(
  Component.provide(Layer.mergeAll(LiveChange.layer, SendComments.layer).pipe(Layer.provide(ApiClient.layer)))
)
