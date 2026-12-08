import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ChunkId, PrNumber, PushId, ShipId } from "../../../src/domain/ids"
import { ChangeAt } from "../../../src/domain/review"
import {
  draftPr,
  initialTicks,
  neededBy,
  numberRanges,
  shipBlocked,
  shipSelection,
  shipTarget,
  type PrView,
  type ShipTarget,
  unshipped
} from "../../../src/domain/ship"
import { changeAt, type ChangeView, type ChunkSummary } from "../../../src/domain/view"
import { Button } from "../../kit/Button"
import { fileCount } from "../../kit/ChunkRow"
import { ConfirmDialog } from "../../kit/Dialog"
import { Field } from "../../kit/Field"
import { ShipChunkRow } from "../../kit/ShipChunkRow"
import { Tag } from "../../kit/Tag"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient } from "../services/ApiClient"
import { plural } from "./ReviewActions"
import "./PrActions.css"

export const PrActionsMessage = UiSchema.TaggedEnum({
  PressedOpen: {},
  PressedNext: { number: PrNumber },
  MadePushId: { id: PushId },
  Updated: {},
  Toggled: { chunk: ChunkId },
  ChangedTitle: { text: Schema.String },
  ChangedBody: { text: Schema.String },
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
    chunks: Schema.NonEmptyArray(ChunkId),
    title: Schema.String,
    body: Schema.String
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
          BadSelection: () => failed("Those chunks can't ship without the ones they depend on.")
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
  ticked: Schema.Array(ChunkId),
  title: Schema.NullOr(Schema.String),
  body: Schema.NullOr(Schema.String),
  shipId: Schema.NullOr(ShipId),
  pushId: Schema.NullOr(PushId),
  sending: Schema.Boolean,
  failed: Schema.NullOr(Schema.String)
})
type Model = typeof Model.Type

const chunkWord = (count: number) => plural(count, "chunk", "chunks")

const openLabel = (count: number) => `Open PR · ${chunkWord(count)}`

const tickedChunks = (view: ChangeView, ticked: ReadonlyArray<ChunkId>) =>
  view.chunks.filter((chunk) => ticked.includes(chunk.id))

const drafted = (view: ChangeView, model: Model) => {
  const draft = draftPr(tickedChunks(view, model.ticked), view.chunks.length)
  return { title: model.title ?? draft.title, body: model.body ?? draft.body }
}

const targetOf = (view: ChangeView, ticked: number) =>
  shipTarget({ branch: view.branch ?? "", baseRef: view.base.ref, prs: view.prs, chunks: view.chunks.length, ticked })

const pushLine = (target: ShipTarget, staying: ReadonlyArray<ChunkSummary>) => {
  if (target._tag === "WholeBranch") return `Pushes ${target.branch} as it is, for a PR into ${target.onto}`
  const rest = staying.length === 0
    ? ""
    : ` · ${numberRanges(staying.map((chunk) => chunk.num))} ${staying.length === 1 ? "stays" : "stay"} on the stack, restacked on top`
  return `Pushes ${target.branch} off ${target.onto}${rest}`
}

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

const Tags = <M>(h: Html.H<M>, chunk: ChunkSummary, needed: number | undefined, ticked: boolean) => [
  needed !== undefined && Tag(h, { tone: "accent", label: `needed by ${String(needed).padStart(2, "0")}` }),
  ticked && chunk.review._tag !== "Reviewed" && Tag(h, { tone: "neutral", label: "Unreviewed" })
]

const Dialog = (h: Html.H<PrActionsMessage>, view: ChangeView, model: Model) => {
  const open = unshipped(view.chunks, view.prs)
  const needed = neededBy(open, model.ticked)
  const target = targetOf(view, model.ticked.length)
  const { title, body } = drafted(view, model)
  const staying = open.filter((chunk) => !model.ticked.includes(chunk.id))
  const close = PrActionsMessage.Closed()
  const confirm = PrActionsMessage.Confirmed()
  const cannot = model.ticked.length === 0 ? "Tick a chunk to ship" : title.trim() === "" ? "Give the PR a title" : undefined
  return ConfirmDialog(h, {
    key: "open-pr",
    open: model.open,
    eyebrow: "Open PR",
    title: target._tag === "WholeBranch" ? "Ship the whole stack" : "Ship part of the stack",
    meta: `${target.branch} → ${target.onto}`,
    note: "Comments, chat, review state and approvals stay on this machine.",
    body: [
      h.div.class("op-head").children(
        h.span.class("op-label").children("Chunks · rail order"),
        h.span.class("op-count").children(`${model.ticked.length} of ${open.length} ticked`)
      ),
      h.div.class("op-rows").children(
        open.map((chunk) => {
          const ticked = model.ticked.includes(chunk.id)
          return h.div.key(chunk.id).children(
            ShipChunkRow(h, {
              checked: ticked,
              num: chunk.num,
              title: chunk.title,
              files: fileCount(chunk.files.length),
              adds: chunk.adds,
              dels: chunk.dels,
              tags: Tags(h, chunk, needed.get(chunk.id), ticked),
              onToggle: PrActionsMessage.Toggled({ chunk: chunk.id })
            })
          )
        })
      ),
      h.div.class("op-fields").children(
        Field(h, {
          label: "Title",
          hint: "Drafted from the ticked chunks",
          multiline: false,
          value: title,
          onInput: (text) => PrActionsMessage.ChangedTitle({ text })
        }),
        Field(h, {
          label: "Description",
          hint: "Edit before opening",
          multiline: true,
          value: body,
          onInput: (text) => PrActionsMessage.ChangedBody({ text })
        }),
        h.p.class("op-push").children(h.span.class("op-push-icon").attr("aria-hidden", "true"), pushLine(target, staying)),
        model.failed !== null && h.p.class("op-error").attr("role", "alert").children(`Couldn't open the PR: ${model.failed}`)
      )
    ],
    actions: [
      Button(h, { tone: "ghost", label: "Cancel", kbd: "Esc", onClick: close }),
      Button(h, {
        tone: "primary",
        label: model.sending ? "Opening…" : openLabel(model.ticked.length),
        kbd: "⌘↵",
        onClick: confirm,
        ...(cannot === undefined ? {} : { disabled: cannot })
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
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: ($) =>
    $.set({ open: false, ticked: [], title: null, body: null, shipId: null, pushId: null, sending: false, failed: null })
      .run(NewShipId.make(), NewPushId.make()),
  update: ($, message) => {
    const view = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value : undefined
    const open = view === undefined ? [] : unshipped(view.chunks, view.prs)
    return PrActionsMessage.match(message, {
      PressedOpen: () =>
        view === undefined || shipBlocked(view) !== null
          ? $.model
          : $.evolve({ open: true, ticked: initialTicks(open), title: null, body: null, failed: null }),
      PressedNext: ({ number }) => {
        const pr = view?.prs.find((candidate) => candidate.number === number)
        const id = $.model.pushId
        if (view === undefined || pr === undefined || pr.next._tag === "None" || id === null || $.model.sending) return $.model
        const step = pr.next._tag === "Push" ? "push" : "retarget"
        return $.evolve({ sending: true, failed: null }).run(UpdatePullRequest.make({ step, number, change: changeAt(view), id }))
      },
      MadePushId: ({ id }) => $.evolve({ pushId: id }),
      Updated: () => $.evolve({ sending: false, pushId: null }).run(NewPushId.make()),
      Toggled: ({ chunk }) => $.evolve({ ticked: shipSelection(open, $.model.ticked, chunk) }),
      ChangedTitle: ({ text }) => $.evolve({ title: text }),
      ChangedBody: ({ text }) => $.evolve({ body: text }),
      Confirmed: () => {
        const [first, ...rest] = $.model.ticked
        const id = $.model.shipId
        if (view === undefined || first === undefined || id === null || $.model.sending) return $.model
        const { title, body } = drafted(view, $.model)
        if (title.trim() === "") return $.model
        return $.evolve({ sending: true, failed: null }).run(
          OpenPullRequest.make({ change: changeAt(view), id, chunks: [first, ...rest], title: title.trim(), body })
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
    const open = unshipped(view.chunks, view.prs)
    const waiting = view.prs.find((pr) => pr.next._tag !== "None")
    if (waiting !== undefined) return NextStep(h, waiting, model)
    if (open.length === 0 || view.verdict._tag === "Locked") return h.span.class("op")
    const blocked = shipBlocked(view)
    const count = initialTicks(open).length
    return h.span.class("op").children(
      Button(h, {
        tone: "secondary",
        label: count === 0 ? "Open PR" : openLabel(count),
        onClick: PrActionsMessage.PressedOpen(),
        ...(blocked === null ? {} : { disabled: blocked })
      }),
      Dialog(h, view, model)
    )
  }
})

export const PrActions = PrActionsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(LiveChange.layer, OpenPullRequest.layer, UpdatePullRequest.layer).pipe(Layer.provide(ApiClient.layer))
  )
)
