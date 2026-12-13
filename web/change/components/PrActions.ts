import { Effect, Layer, Result, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ChunkId, PrNumber, PushId, ShipId } from "../../../src/domain/ids"
import { ChangeAt } from "../../../src/domain/review"
import type { ShipSettingsView } from "../../../src/api/Api"
import {
  branchNames,
  nextStepLabel,
  numberRanges,
  type Onto,
  parseTemplate,
  parseTitleTemplate,
  prTitle,
  type PrView,
  type Readiness,
  rebuiltChunks,
  shipBlocked,
  ShipSettings,
  shipPlan,
  StackToolSetting,
  Tool,
  toolFor,
  trunkOf,
  waitingPr
} from "../../../src/domain/ship"
import { changeAt, type ChangeView } from "../../../src/domain/view"
import { Button } from "../../kit/Button"
import { plural, twoDigits } from "../../kit/ChunkRow"
import { ConfirmDialog } from "../../kit/Dialog"
import { Field } from "../../kit/Field"
import { SegmentedControl } from "../../kit/SegmentedControl"
import { ShipChunkRow } from "../../kit/ShipChunkRow"
import { LiveChange } from "../queries/LiveChange"
import { SavedShipSettings } from "../queries/SavedShipSettings"
import { ApiClient } from "../services/ApiClient"
import { PushPreview, PushPreviewMessage } from "./PushPreview"
import "./PrActions.css"

export const PrActionsMessage = UiSchema.TaggedEnum({
  PressedOpen: {},
  PressedNext: { number: PrNumber },
  HoveredNext: { number: PrNumber },
  LeftNext: {},
  PickedTool: { tool: StackToolSetting },
  EditedTemplate: { text: Schema.String },
  EditedTitle: { text: Schema.String },
  EditedInstructions: { text: Schema.String },
  MadePushId: { id: PushId },
  Updated: {},
  Confirmed: {},
  Closed: {},
  MadeShipId: { id: ShipId },
  Opened: {},
  Failed: { reason: Schema.String },
  Dismissed: {}
})
type PrActionsMessage = typeof PrActionsMessage.Type

const failed = (reason: string) => Effect.succeed(PrActionsMessage.Failed({ reason }))

export class OpenPullRequest extends Command.Service<OpenPullRequest>()("stackdiff/web/change/OpenPullRequest", {
  args: {
    change: ChangeAt,
    id: ShipId,
    chunks: Schema.NonEmptyArray(ChunkId),
    settings: ShipSettings
  },
  success: PrActionsMessage,
  invalidates: () => [SavedShipSettings]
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
  failed: Schema.NullOr(Schema.String),
  tool: Schema.NullOr(StackToolSetting),
  template: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  instructions: Schema.NullOr(Schema.String)
})
type Model = typeof Model.Type

const closedDraft = { tool: null, template: null, title: null, instructions: null } as const

const toolNames: Record<Tool, string> = { graphite: "Graphite", "gh-stack": "gh stack", git: "git + gh" }

const planOf = (view: ChangeView) =>
  shipPlan({ branch: view.branch ?? "", baseRef: view.base.ref, chunks: view.chunks, prs: view.prs })

const draftOf = (view: ChangeView, model: Model, saved: ShipSettingsView) => {
  const plan = planOf(view)
  const tool = model.tool ?? saved.settings.tool
  const text = model.template ?? saved.settings.branchTemplate
  const titleText = model.title ?? saved.settings.titleTemplate
  const instructions = model.instructions ?? saved.settings.instructions
  const template = parseTemplate(text)
  const titleTemplate = parseTitleTemplate(titleText)
  const names = Result.flatMap(template, (parsed) =>
    branchNames(parsed, { branch: view.branch ?? "", baseRef: view.base.ref, prs: view.prs, chunks: plan.shipping }))
  const titles = Result.map(titleTemplate, (parsed) => plan.shipping.map((chunk) => prTitle(parsed, chunk)))
  const settings = Result.all({ branchTemplate: template, titleTemplate }).pipe(
    Result.map((templates): ShipSettings => ({ tool, ...templates, instructions }))
  )
  const { readiness } = toolFor(tool, saved)
  const shippable = plan.shipping.length === 0
    ? Result.fail("Nothing to ship")
    : readiness._tag === "Blocked"
    ? Result.fail(readiness.reason)
    : Result.flatMap(names, () => settings)
  return { ...plan, tool, text, titleText, instructions, names, titles, shippable }
}

type Draft = ReturnType<typeof draftOf>

const prCount = (count: number) => plural(count, "PR", "PRs")

const shipLabel = (view: ChangeView, count: number) => {
  if (count === 0) return "Ship"
  return view.prs.length === 0 ? `Ship ${plural(count, "chunk", "chunks")}` : `Ship ${count} more`
}

const ontoLabel = (onto: Onto) => onto.num === null ? onto.branch : twoDigits(onto.num)

const nextStepTitle = (view: ChangeView, pr: PrView) => {
  const where = pr.next._tag === "Retarget" ? ` on ${pr.next.onto}` : ""
  return [
    `Rebuild #${pr.number} and the PRs above it${where}, one commit each:`,
    ...rebuiltChunks(view.chunks, view.prs, pr.number).map((chunk) => `${twoDigits(chunk.num)} ${chunk.title}`)
  ].join("\n")
}

const NextStep = (h: Html.H<PrActionsMessage>, view: ChangeView, pr: PrView, model: Model) =>
  h.span.class("op").children(
    h.span.class("op-next")
      .on("pointerenter", PrActionsMessage.HoveredNext({ number: pr.number }))
      .on("pointerleave", PrActionsMessage.LeftNext())
      .on("focusin", PrActionsMessage.HoveredNext({ number: pr.number }))
      .on("focusout", PrActionsMessage.LeftNext())
      .children(
        Button(h, {
          tone: "secondary",
          label: model.sending ? "Pushing…" : nextStepLabel(view.chunks, view.prs, pr),
          title: nextStepTitle(view, pr),
          onClick: PrActionsMessage.PressedNext({ number: pr.number }),
          busy: model.sending
        })
      ),
    model.failed !== null && !model.open && h.span.class("op-failed").children(
      h.span.class("op-failed-text").attr("role", "alert").children(model.failed),
      h.button.class("op-dismiss").attr("type", "button").attr("aria-label", "Dismiss")
        .on("click", PrActionsMessage.Dismissed())
    )
  )

const reasonWhy = (readiness: Readiness) => readiness._tag === "Blocked" ? readiness.reason : undefined

const ToolPicker = (h: Html.H<PrActionsMessage>, draft: Draft, saved: ShipSettingsView) => {
  const options = [
    { setting: "auto" as const, label: `Auto · ${toolNames[saved.auto]}`, disabled: undefined },
    ...Tool.literals.map((tool) => ({ setting: tool, label: toolNames[tool], disabled: reasonWhy(saved.readiness[tool]) }))
  ]
  const blocked = options.filter((option) => option.disabled !== undefined)
  return h.div.class("op-setting").children(
    h.span.class("op-label").children("Stack tool"),
    SegmentedControl(h, {
      label: "Stack tool",
      segments: options.map(({ setting, label, disabled }) => ({
        label,
        active: draft.tool === setting,
        onClick: PrActionsMessage.PickedTool({ tool: setting }),
        disabled
      }))
    }),
    blocked.length > 0 && h.ul.class("op-blocked").children(
      blocked.map(({ label, disabled }) => h.li.key(label).children(`${label}: ${disabled}`))
    )
  )
}

const Dialog = (h: Html.H<PrActionsMessage>, view: ChangeView, model: Model, saved: ShipSettingsView | null) => {
  const draft = saved === null ? null : draftOf(view, model, saved)
  const { shipping, bottom, later } = draft ?? planOf(view)
  const names = draft !== null && Result.isSuccess(draft.names) ? draft.names.success : []
  const titles = draft !== null && Result.isSuccess(draft.titles) ? draft.titles.success : []
  const close = PrActionsMessage.Closed()
  const confirm = PrActionsMessage.Confirmed()
  const refusal = draft === null
    ? "Reading the ship settings…"
    : Result.isFailure(draft.shippable)
    ? draft.shippable.failure
    : null
  return ConfirmDialog(h, {
    key: "open-pr",
    open: model.open,
    eyebrow: "Open PRs",
    title: "Ship stack",
    meta: `${view.branch} → ${trunkOf(view.base.ref)}`,
    note: "Comments, chat and approvals stay on this machine.",
    body: [
      draft !== null && saved !== null && h.div.class("op-settings").children(
        ToolPicker(h, draft, saved),
        Field(h, {
          label: "Branch name",
          hint: "{chunk} {n}",
          value: draft.text,
          error: Result.isFailure(draft.names) ? draft.names.failure : null,
          onInput: (text) => PrActionsMessage.EditedTemplate({ text })
        }),
        Field(h, {
          label: "Title",
          hint: "{title}",
          value: draft.titleText,
          placeholder: "{title}",
          error: Result.isFailure(draft.titles) ? draft.titles.failure : null,
          onInput: (text) => PrActionsMessage.EditedTitle({ text })
        }),
        Field(h, {
          label: "Description",
          hint: "for the agent",
          value: draft.instructions,
          placeholder: "Follow .github/pull_request_template.md. Lead with why, list how to test.",
          error: null,
          rows: 3,
          onInput: (text) => PrActionsMessage.EditedInstructions({ text })
        })
      ),
      h.div.class("op-head").children(
        h.span.class("op-label").children("One PR per chunk · bottom up")
      ),
      h.ol.class("op-rows").children(
        shipping.map((chunk, index) => {
          const below = shipping[index - 1]
          return ShipChunkRow(h, {
            num: chunk.num,
            title: titles[index] ?? chunk.title,
            branch: names[index] ?? null,
            onto: below === undefined ? ontoLabel(bottom) : twoDigits(below.num),
            adds: chunk.adds,
            dels: chunk.dels
          })
        })
      ),
      h.div.class("op-foot").children(
        names.length > 0 && h.p.class("op-move").children(
          `Then you are on ${names.at(-1)}: your files stay as they are, staged changes get unstaged.`
        ),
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
        label: model.sending ? "Opening…" : `Open ${prCount(shipping.length)}`,
        kbd: "⌘↵",
        onClick: confirm,
        busy: model.sending,
        ...(refusal === null ? {} : { disabled: refusal })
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
    saved: { query: SavedShipSettings, args: () => ({}) }
  }
}).make({
  init: ($) =>
    $.set({ open: false, shipId: null, pushId: null, sending: false, failed: null, ...closedDraft }).run(
      NewShipId.make(),
      NewPushId.make()
    ),
  update: ($, message) => {
    const view = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value : undefined
    const saved = AsyncResult.isSuccess($.queries.saved) ? $.queries.saved.value : undefined
    return PrActionsMessage.match(message, {
      PressedOpen: () =>
        view === undefined || shipBlocked(view) !== null ? $.model : $.evolve({ open: true, failed: null, ...closedDraft }),
      PickedTool: ({ tool }) =>
        tool !== "auto" && saved?.readiness[tool]._tag === "Blocked" ? $.model : $.evolve({ tool }),
      EditedTemplate: ({ text }) => $.evolve({ template: text }),
      EditedTitle: ({ text }) => $.evolve({ title: text }),
      EditedInstructions: ({ text }) => $.evolve({ instructions: text }),
      PressedNext: ({ number }) => {
        const pr = view?.prs.find((candidate) => candidate.number === number)
        const id = $.model.pushId
        if (view === undefined || pr === undefined || pr.next._tag === "None" || id === null || $.model.sending) return $.model
        const step = pr.next._tag === "Push" ? "push" : "retarget"
        return $.evolve({ sending: true, failed: null }).run(UpdatePullRequest.make({ step, number, change: changeAt(view), id }))
      },
      HoveredNext: ({ number }) => $.send(PushPreview, PushPreviewMessage.Hovered({ number })),
      LeftNext: () => $.send(PushPreview, PushPreviewMessage.Left()),
      MadePushId: ({ id }) => $.evolve({ pushId: id }),
      Updated: () =>
        $.evolve({ sending: false, pushId: null }).send(PushPreview, PushPreviewMessage.Left()).run(NewPushId.make()),
      Confirmed: () => {
        const id = $.model.shipId
        if (view === undefined || saved === undefined || id === null || $.model.sending) return $.model
        const draft = draftOf(view, $.model, saved)
        const [first, ...rest] = draft.shipping.map((chunk) => chunk.id)
        if (first === undefined || Result.isFailure(draft.shippable)) return $.model
        return $.evolve({ sending: true, failed: null }).run(
          OpenPullRequest.make({ change: changeAt(view), id, chunks: [first, ...rest], settings: draft.shippable.success })
        )
      },
      Closed: () => $.evolve({ open: false, ...closedDraft }),
      MadeShipId: ({ id }) => $.evolve({ shipId: id }),
      Opened: () => $.evolve({ open: false, sending: false, shipId: null, ...closedDraft }).run(NewShipId.make()),
      Failed: ({ reason }) => $.evolve({ sending: false, failed: reason }),
      Dismissed: () => $.evolve({ failed: null })
    })
  },
  view: (h, model) => {
    if (!AsyncResult.isSuccess(h.queries.change)) return h.span.class("op")
    const view = h.queries.change.value
    const waiting = waitingPr(view.prs)
    if (waiting !== undefined) return NextStep(h, view, waiting, model)
    const { shipping, later } = planOf(view)
    if (shipping.length + later.length === 0 || view.verdict._tag === "Locked") return h.span.class("op")
    const blocked = shipBlocked(view)
    const saved = AsyncResult.isSuccess(h.queries.saved) ? h.queries.saved.value : null
    return h.span.class("op").children(
      Button(h, {
        tone: blocked === null && later.length === 0 ? "primary" : "secondary",
        label: shipLabel(view, shipping.length),
        onClick: PrActionsMessage.PressedOpen(),
        ...(blocked === null ? {} : { disabled: blocked })
      }),
      Dialog(h, view, model, saved)
    )
  }
})

export const PrActions = PrActionsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(LiveChange.layer, SavedShipSettings.layer, OpenPullRequest.layer, UpdatePullRequest.layer).pipe(
      Layer.provide(ApiClient.layer)
    )
  )
)
