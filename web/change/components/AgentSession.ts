import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { EventId } from "../../../src/domain/ids"
import { ChangeAt } from "../../../src/domain/review"
import type { AgentStatus as Status } from "../../../src/domain/session"
import { changeAt } from "../../../src/domain/view"
import { AgentStatus, type AgentState } from "../../kit/AgentStatus"
import { Button } from "../../kit/Button"
import { ConfirmDialog } from "../../kit/Dialog"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient, settleWrite, WriteFailure } from "../services/ApiClient"
import { clockTime } from "./CommentThread"
import "./AgentSession.css"

export const AgentSessionMessage = UiSchema.TaggedEnum({
  PressedStatus: {},
  ClosedDialog: {},
  ConfirmedEnd: {},
  SucceededEnd: {},
  FailedWrite: { failure: WriteFailure }
})
type AgentSessionMessage = typeof AgentSessionMessage.Type

export class EndSession extends Command.Service<EndSession>()("stackdiff/web/change/EndSession", {
  args: { change: ChangeAt },
  success: AgentSessionMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ change }) =>
      api.session.close({ payload: { change, id: EventId.make(crypto.randomUUID()) } }).pipe(
        settleWrite<AgentSessionMessage>({
          saved: AgentSessionMessage.SucceededEnd(),
          failed: (failure) => AgentSessionMessage.FailedWrite({ failure })
        })
      )
  }))
}

const counted = (count: number, noun: string) => count === 0 ? [] : [count === 1 ? `1 ${noun}` : `${count} ${noun}s`]

const workingOn = (status: Extract<Status, { _tag: "Working" }>) =>
  ["working", ...counted(status.comments, "comment"), ...counted(status.messages, "chat message"), `since ${clockTime(status.since)}`]
    .join(" · ")

const agentLabel = (status: Status): { readonly state: AgentState; readonly label: string } => {
  switch (status._tag) {
    case "Waiting":
      return { state: "waiting", label: "waiting" }
    case "Working":
      return { state: "working", label: workingOn(status) }
    case "Offline":
      return { state: "offline", label: status.queued === 0 ? "offline" : `offline · ${status.queued} queued` }
    case "Ended":
      return { state: "ended", label: "session ended" }
  }
}

const failureNote = {
  ChangeMoved: "The branch changed. The session is still open.",
  Unsaved: "Couldn't end the session. Try again."
} satisfies Record<WriteFailure, string>

export const AgentSessionNoDeps = Html.component({
  name: "AgentSession",
  model: Schema.Struct({ open: Schema.Boolean, ending: Schema.Boolean, failed: Schema.NullOr(WriteFailure) }),
  message: AgentSessionMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: ($) => $.set({ open: false, ending: false, failed: null }),
  update: ($, message) => {
    const view = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value : undefined
    return AgentSessionMessage.match(message, {
      PressedStatus: () => $.evolve({ open: true, failed: null }),
      ClosedDialog: () => $.evolve({ open: false }),
      ConfirmedEnd: () =>
        view === undefined || $.model.ending
          ? $.model
          : $.evolve({ ending: true, failed: null }).run(EndSession.make({ change: changeAt(view) })),
      SucceededEnd: () => $.evolve({ open: false, ending: false }),
      FailedWrite: ({ failure }) => $.evolve({ ending: false, failed: failure })
    })
  },
  view: (h, model) => {
    const session = AsyncResult.isSuccess(h.queries.change) ? h.queries.change.value.session : null
    if (session === null) return h.span.style({ display: "contents" })
    const { state, label } = agentLabel(session.status)
    const live = session.status._tag !== "Ended"
    const close = AgentSessionMessage.ClosedDialog()
    return h.span.style({ display: "contents" }).children(
      AgentStatus(h, { state, name: session.agent, label, ...(live ? { onClick: AgentSessionMessage.PressedStatus() } : {}) }),
      live &&
        ConfirmDialog(h, {
          key: "end-session",
          open: model.open,
          eyebrow: "Agent session",
          title: `End the session with ${session.agent}?`,
          meta: session.id,
          note: "Only this machine. The review stays as it is.",
          body: [
            h.p.class("as-text").children(
              `${session.agent} stops listening. Your comments, approvals and replies stay.`
            ),
            model.failed !== null && h.p.class("as-error").attr("role", "alert").children(failureNote[model.failed])
          ],
          actions: [
            Button(h, { tone: "ghost", label: "Cancel", kbd: "Esc", onClick: close }),
            Button(h, {
              tone: "primary",
              label: model.ending ? "Ending…" : "End session",
              kbd: "⌘↵",
              busy: model.ending,
              onClick: AgentSessionMessage.ConfirmedEnd()
            })
          ],
          onSubmit: AgentSessionMessage.ConfirmedEnd(),
          onClose: close
        })
    )
  }
})

export const AgentSession = AgentSessionNoDeps.pipe(
  Component.provide(Layer.mergeAll(LiveChange.layer, EndSession.layer).pipe(Layer.provide(ApiClient.layer)))
)
