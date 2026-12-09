import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ChunkId, PrNumber, PushId, ShipId } from "../../../src/domain/ids"
import { ChangeAt } from "../../../src/domain/review"
import { numberRanges, type Onto, type PrView, shipBlocked, shipPlan, type Tool, trunkOf } from "../../../src/domain/ship"
import { changeAt, type ChangeView } from "../../../src/domain/view"
import { Button } from "../../kit/Button"
import { plural, twoDigits } from "../../kit/ChunkRow"
import { ConfirmDialog } from "../../kit/Dialog"
import { ShipChunkRow } from "../../kit/ShipChunkRow"
import { LiveChange } from "../queries/LiveChange"
import { StackToolChoice } from "../queries/StackToolChoice"
import { ApiClient } from "../services/ApiClient"
import "./PrActions.css"

export const PrActionsMessage = UiSchema.TaggedEnum({
  PressedOpen: {},
  PressedNext: { number: PrNumber },
  MadePushId: { id: PushId },
  Updated: {},
  Confirmed: {},
  Closed: {},
  MadeShipId: { id: ShipId },
  Opened: {},
  Failed: { reason: Schema.String }
})
type PrActionsMessage = typeof PrActionsMessage.Type

const failed = (reason: string) => Effect.succeed(PrActionsMessage.Failed({ reason }))

export class OpenPullRequest extends Command.Service<OpenPullRequest>()("stackdiff/web/change/OpenPullRequest", {
  args: {
    change: ChangeAt,
    id: ShipId,
    chunks: Schema.NonEmptyArray(ChunkId)
  },
  success: PrActionsMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return (payload) =>
      api.prs.open({ payload }).pipe(
        Effect.as(PrActionsMessage.Opened()),
        Effect.catchTags({
          PrActionFailed: ({ reason }) => failed(reason),
          ShipBlocked: ({ reason }) => failed(reason),
          ChangeMoved: () => failed("The branch changed. Nothing was opened."),
          BadSelection: () => failed("The chunks to ship changed. Look again and retry.")
        }),
        Effect.catch(() => failed("Couldn't reach the review server."))
      )
  }))
}

export class UpdatePullRequest extends Command.Service<UpdatePullRequest>()("stackdiff/web/change/UpdatePullRequest", {
  args: { step: Schema.Literals(["push", "retarget"]), number: PrNumber, change: ChangeAt, id: PushId },
  success: PrActionsMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ step, number, change, id }) =>
      api.prs[step]({ params: { number }, payload: { change, id } }).pipe(
        Effect.as(PrActionsMessage.Updated()),
        Effect.catchTags({
          PrActionFailed: ({ reason }) => failed(reason),
          ChangeMoved: () => failed("The branch changed. Nothing was pushed."),
          PrNotFound: () => failed(`No PR #${number} on this change.`)
        }),
        Effect.catch(() => failed("Couldn't reach the review server."))
      )
  }))
}

export const NewPushId = Command.make(
  "NewPushId",
  {},
  () => Effect.sync(() => PrActionsMessage.MadePushId({ id: PushId.make(crypto.randomUUID()) }))
)

export const NewShipId = Command.make(
  "NewShipId",
  {},
  () => Effect.sync(() => PrActionsMessage.MadeShipId({ id: ShipId.make(crypto.randomUUID()) }))
)

const Model = Schema.Struct({
  open: Schema.Boolean,
  shipId: Schema.NullOr(ShipId),
  pushId: Schema.NullOr(PushId),
  sending: Schema.Boolean,
  failed: Schema.NullOr(Schema.String)
})
type Model = typeof Model.Type

const toolNames: Record<Tool, string> = { graphite: "Graphite", "gh-stack": "gh stack", git: "git + gh" }

const planOf = (view: ChangeView) =>
  shipPlan({ branch: view.branch ?? "", baseRef: view.base.ref, chunks: view.chunks, prs: view.prs })

const prCount = (count: number) => plural(count, "PR", "PRs")

const shipLabel = (view: ChangeView, count: number) => {
  if (count === 0) return "Ship"
  return view.prs.length === 0 ? `Ship ${plural(count, "chunk", "chunks")}` : `Ship ${count} more`
}

const ontoLabel = (onto: Onto) => onto.num === null ? onto.branch : twoDigits(onto.num)

const NextStep = (h: Html.H<PrActionsMessage>, pr: PrView, model: Model) => {
  const label = pr.next._tag === "Push" ? `Push #${pr.number}` : `Restack #${pr.number}`
  const onto = pr.next._tag === "Retarget" ? `Restack #${pr.number} onto ${pr.next.onto}` : `Push the new commits to #${pr.number}`
  return h.span.class("op").children(
    model.failed !== null && !model.open && h.span.class("op-failed").attr("role", "alert").attr("title", model.failed).children(model.failed),
    h.span.class("op-next").attr("title", onto).children(
      Button(h, {
        tone: "secondary",
        label: model.sending ? "Pushing…" : label,
        onClick: PrActionsMessage.PressedNext({ number: pr.number })
      })
    )
  )
}

const Dialog = (h: Html.H<PrActionsMessage>, view: ChangeView, model: Model, tool: Tool | null) => {
  const { levels, later } = planOf(view)
  const close = PrActionsMessage.Closed()
  const confirm = PrActionsMessage.Confirmed()
  return ConfirmDialog(h, {
    key: "open-pr",
    open: model.open,
    eyebrow: "Open PRs",
    title: tool === null ? "Ship stack" : `Ship stack · via ${toolNames[tool]}`,
    meta: `${view.branch} → ${trunkOf(view.base.ref)}`,
    note: "Comments, chat and approvals stay on this machine.",
    body: [
      h.div.class("op-head").children(
        h.span.class("op-label").children("One PR per chunk · bottom up")
      ),
      h.ol.class("op-rows").children(
        levels.map(({ chunk, onto }) =>
          ShipChunkRow(h, {
            num: chunk.num,
            title: chunk.title,
            onto: ontoLabel(onto),
            adds: chunk.adds,
            dels: chunk.dels
          })
        )
      ),
      h.div.class("op-foot").children(
        later.length > 0 && h.p.class("op-later").children(
          h.span.class("op-later-icon").attr("aria-hidden", "true"),
          `${numberRanges(later.map((chunk) => chunk.num))} not approved yet: ship them later on top`
        ),
        model.failed !== null && h.p.class("op-error").attr("role", "alert").children(`Couldn't open the PRs: ${model.failed}`)
      )
    ],
    actions: [
      Button(h, { tone: "ghost", label: "Cancel", kbd: "Esc", onClick: close }),
      Button(h, {
        tone: "primary",
        label: model.sending ? "Opening…" : `Open ${prCount(levels.length)}`,
        kbd: "⌘↵",
        onClick: confirm,
        ...(levels.length === 0 ? { disabled: "Nothing to ship" } : {})
      })
    ],
    onSubmit: confirm,
    onClose: close
  })
}

export const PrActionsNoDeps = Html.component({
  name: "OpenPr",
  model: Model,
  message: PrActionsMessage,
  queries: {
    change: { query: LiveChange, args: () => ({}) },
    tool: { query: StackToolChoice, args: () => ({}) }
  }
}).make({
  init: ($) =>
    $.set({ open: false, shipId: null, pushId: null, sending: false, failed: null }).run(NewShipId.make(), NewPushId.make()),
  update: ($, message) => {
    const view = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value : undefined
    return PrActionsMessage.match(message, {
      PressedOpen: () =>
        view === undefined || shipBlocked(view) !== null ? $.model : $.evolve({ open: true, failed: null }),
      PressedNext: ({ number }) => {
        const pr = view?.prs.find((candidate) => candidate.number === number)
        const id = $.model.pushId
        if (view === undefined || pr === undefined || pr.next._tag === "None" || id === null || $.model.sending) return $.model
        const step = pr.next._tag === "Push" ? "push" : "retarget"
        return $.evolve({ sending: true, failed: null }).run(UpdatePullRequest.make({ step, number, change: changeAt(view), id }))
      },
      MadePushId: ({ id }) => $.evolve({ pushId: id }),
      Updated: () => $.evolve({ sending: false, pushId: null }).run(NewPushId.make()),
      Confirmed: () => {
        const id = $.model.shipId
        const [first, ...rest] = view === undefined ? [] : planOf(view).levels.map((level) => level.chunk.id)
        if (view === undefined || first === undefined || id === null || $.model.sending) return $.model
        return $.evolve({ sending: true, failed: null }).run(
          OpenPullRequest.make({ change: changeAt(view), id, chunks: [first, ...rest] })
        )
      },
      Closed: () => $.evolve({ open: false }),
      MadeShipId: ({ id }) => $.evolve({ shipId: id }),
      Opened: () => $.evolve({ open: false, sending: false, shipId: null }).run(NewShipId.make()),
      Failed: ({ reason }) => $.evolve({ sending: false, failed: reason })
    })
  },
  view: (h, model) => {
    if (!AsyncResult.isSuccess(h.queries.change)) return h.span.class("op")
    const view = h.queries.change.value
    const waiting = view.prs.find((pr) => pr.next._tag !== "None")
    if (waiting !== undefined) return NextStep(h, waiting, model)
    const { levels, later } = planOf(view)
    if (levels.length + later.length === 0 || view.verdict._tag === "Locked") return h.span.class("op")
    const blocked = shipBlocked(view)
    const tool = AsyncResult.isSuccess(h.queries.tool) ? h.queries.tool.value.tool : null
    return h.span.class("op").children(
      Button(h, {
        tone: "secondary",
        label: shipLabel(view, levels.length),
        onClick: PrActionsMessage.PressedOpen(),
        ...(blocked === null ? {} : { disabled: blocked })
      }),
      Dialog(h, view, model, tool)
    )
  }
})

export const PrActions = PrActionsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(LiveChange.layer, StackToolChoice.layer, OpenPullRequest.layer, UpdatePullRequest.layer).pipe(
      Layer.provide(ApiClient.layer)
    )
  )
)
