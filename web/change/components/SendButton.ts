import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { unsentFrom } from "../../../src/domain/comments"
import { ChunkId, SendId } from "../../../src/domain/ids"
import { ChangeAt } from "../../../src/domain/review"
import { changeAt, type ChangeView, listeningAgent, readOnly } from "../../../src/domain/view"
import { Button } from "../../kit/Button"
import { plural } from "../../kit/ChunkRow"
import { ConfirmDialog } from "../../kit/Dialog"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient, settleWrite, WriteFailure } from "../services/ApiClient"
import "./ReviewActions.css"

export const SendButtonMessage = UiSchema.TaggedEnum({
  PressedSend: {},
  ChangedSummary: { text: Schema.String },
  ConfirmedSend: {},
  ClosedDialog: {},
  MadeSendId: { id: SendId },
  SucceededSend: {},
  FailedWrite: { failure: WriteFailure }
})
type SendButtonMessage = typeof SendButtonMessage.Type

const failed = (failure: WriteFailure) => SendButtonMessage.FailedWrite({ failure })

export class SendComments extends Command.Service<SendComments>()("stackdiff/web/change/SendComments", {
  args: { change: ChangeAt, id: SendId, summary: Schema.NullOr(Schema.String), chunk: Schema.NullOr(ChunkId) },
  success: SendButtonMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return (payload) =>
      api.change.send({ payload }).pipe(settleWrite<SendButtonMessage>({ saved: SendButtonMessage.SucceededSend(), failed }))
  }))
}

export const NewSendId = Command.make(
  "NewSendId",
  {},
  () => Effect.sync(() => SendButtonMessage.MadeSendId({ id: SendId.make(crypto.randomUUID()) }))
)

const shortSha = (sha: string) => sha.slice(0, 7)

const summaryOf = (text: string) => text.trim() === "" ? null : text.trim()

const failureNote = {
  ChangeMoved: "The branch changed before this was saved. Nothing was saved.",
  Unsaved: "Couldn't save. Try again."
} satisfies Record<WriteFailure, string>

const FailureNote = <M>(h: Html.H<M>, failed: WriteFailure | null) =>
  failed !== null && h.p.class("ra-error").attr("role", "alert").children(failureNote[failed])

const unsentCount = (view: ChangeView, chunk: ChunkId | null) => unsentFrom(view.comments, chunk).length

export const SendButtonNoDeps = Html.component({
  name: "SendButton",
  props: Schema.Struct({ chunk: Schema.NullOr(ChunkId) }),
  model: Schema.Struct({
    open: Schema.Boolean,
    summary: Schema.String,
    sendId: Schema.NullOr(SendId),
    failed: Schema.NullOr(WriteFailure)
  }),
  message: SendButtonMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: ($) => $.set({ open: false, summary: "", sendId: null, failed: null }).run(NewSendId.make()),
  update: ($, message) => {
    const view = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value : undefined
    const { chunk } = $.props
    return SendButtonMessage.match(message, {
      PressedSend: () =>
        view === undefined || unsentCount(view, chunk) === 0 || readOnly(view) !== null
          ? $.model
          : $.evolve({ open: true, failed: null }),
      ChangedSummary: ({ text }) => $.evolve({ summary: text }),
      ConfirmedSend: () => {
        const id = $.model.sendId
        if (view === undefined || id === null) return $.model
        return $.evolve({ failed: null }).run(
          SendComments.make({ change: changeAt(view), id, summary: summaryOf($.model.summary), chunk })
        )
      },
      ClosedDialog: () => $.evolve({ open: false }),
      MadeSendId: ({ id }) => $.evolve({ sendId: id }),
      SucceededSend: () => $.evolve({ open: false, summary: "", sendId: null }).run(NewSendId.make()),
      FailedWrite: ({ failure }) => $.evolve({ failed: failure })
    })
  },
  subscriptions: ({ props }) =>
    props.chunk === null ? [HtmlSubscription.shortcuts([{ key: "s", message: SendButtonMessage.PressedSend() }])] : [],
  view: (h, model) => {
    if (!AsyncResult.isSuccess(h.queries.change)) return h.div.class("ra-send")
    const view = h.queries.change.value
    const { chunk } = h.props
    const count = unsentCount(view, chunk)
    const agent = listeningAgent(view)
    const close = SendButtonMessage.ClosedDialog()
    const failure = FailureNote(h, model.failed)
    const locked = readOnly(view)
    const comments = plural(count, "open comment", "open comments")
    return h.div.class("ra-send").children(
      !model.open && failure,
      count > 0 &&
        Button(h, {
          tone: "secondary",
          label: chunk === null ? `Send all ${count}` : `Send ${count} from this chunk`,
          ...(chunk === null ? { kbd: "S" } : {}),
          onClick: SendButtonMessage.PressedSend(),
          ...(locked === null ? {} : { disabled: locked })
        }),
      ConfirmDialog(h, {
        key: "send",
        open: model.open,
        eyebrow: "Send comments",
        title: chunk === null ? `Send ${comments}` : `Send ${comments} from this chunk`,
        meta: shortSha(view.head),
        note: agent === null
          ? "No agent session: nothing leaves this machine."
          : `Goes to ${agent} on this machine, when it next listens.`,
        body: [
          h.p.class("ra-text").children("The comments stay open as the to-do list."),
          h.label.class("ra-summary").children(
            h.span.class("ra-summary-label").children("Summary (optional)"),
            h.textarea.class("ra-summary-input").attr("rows", "2").value(model.summary).on(
              "input",
              ({ value }) => SendButtonMessage.ChangedSummary({ text: value })
            )
          ),
          failure
        ],
        actions: [
          Button(h, { tone: "ghost", label: "Cancel", kbd: "Esc", onClick: close }),
          Button(h, { tone: "primary", label: "Send comments", kbd: "⌘↵", onClick: SendButtonMessage.ConfirmedSend() })
        ],
        onSubmit: SendButtonMessage.ConfirmedSend(),
        onClose: close
      })
    )
  }
})

export const SendButton = SendButtonNoDeps.pipe(
  Component.provide(Layer.mergeAll(LiveChange.layer, SendComments.layer).pipe(Layer.provide(ApiClient.layer)))
)
