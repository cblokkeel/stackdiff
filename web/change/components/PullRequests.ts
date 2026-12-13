import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Popover } from "effect/ui/kit"
import { EventId } from "../../../src/domain/ids"
import { ChangeAt } from "../../../src/domain/review"
import { askBlocked, type PrStatus, type PrView, undescribed } from "../../../src/domain/ship"
import { changeAt, type ChangeView } from "../../../src/domain/view"
import { Button } from "../../kit/Button"
import { TagLink, type TagTone } from "../../kit/Tag"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient } from "../services/ApiClient"
import "./PullRequests.css"

export const PullRequestsMessage = UiSchema.TaggedEnum({
  Checked: {},
  RequestedOpen: {},
  RequestedClose: {},
  PressedAsk: {},
  Asked: {},
  Failed: { reason: Schema.String },
  Dismissed: {}
})
type PullRequestsMessage = typeof PullRequestsMessage.Type

const failed = (reason: string) => Effect.succeed(PullRequestsMessage.Failed({ reason }))

export class AskForDescriptions extends Command.Service<AskForDescriptions>()("stackdiff/web/change/AskForDescriptions", {
  args: { change: ChangeAt },
  success: PullRequestsMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ change }) =>
      api.prs.askForDescriptions({ payload: { change, id: EventId.make(crypto.randomUUID()) } }).pipe(
        Effect.as(PullRequestsMessage.Asked()),
        Effect.catchTags({
          SessionEnded: () => failed("No agent is connected. Nothing was asked."),
          ChangeMoved: () => failed("The branch changed. Nothing was asked.")
        }),
        Effect.catch(() => failed("Couldn't reach the review server."))
      )
  }))
}

export class CheckGitHub extends Command.Service<CheckGitHub>()("stackdiff/web/change/CheckGitHub", {
  args: {},
  success: PullRequestsMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return () => api.prs.refresh().pipe(Effect.ignore, Effect.as(PullRequestsMessage.Checked()))
  }))
}

const statusTag = (status: PrStatus | null): { readonly tone: TagTone; readonly label: string } => {
  if (status === null) return { tone: "neutral", label: "checking" }
  switch (status._tag) {
    case "Draft":
      return { tone: "neutral", label: "Draft" }
    case "Published":
      return { tone: "accent", label: "Published" }
    case "WaitingForChanges":
      return { tone: "del", label: `Waiting for changes · ${status.comments}` }
    case "Approved":
      return { tone: "add", label: "Approved" }
    case "Merged":
      return { tone: "accent", label: "Merged" }
    case "Closed":
      return { tone: "neutral", label: "Closed" }
  }
}

const Chip = <M>(h: Html.H<M>, pr: PrView) => {
  const { tone, label } = statusTag(pr.status)
  return h.span.key(String(pr.number)).class("prs-chip").children(
    TagLink(h, { tone, label: `#${pr.number} ${label}`, href: pr.url }),
    pr.described && h.span.class("prs-described").children("description written")
  )
}

const Ask = (h: Html.H<PullRequestsMessage>, view: ChangeView, model: Model) => {
  const blocked = askBlocked(view.session)
  return undescribed(view.prs).length > 0 && h.span.class("prs-ask").children(
    Button(h, {
      tone: "ghost",
      label: model.asking ? "Asking…" : "Ask agent for descriptions",
      onClick: PullRequestsMessage.PressedAsk(),
      busy: model.asking,
      ...(blocked === null ? {} : { disabled: blocked })
    })
  )
}

const Failure = (h: Html.H<PullRequestsMessage>, reason: string) =>
  h.span.class("prs-failed").children(
    h.span.class("prs-failed-text").attr("role", "alert").children(reason),
    h.button.class("prs-dismiss").attr("type", "button").attr("aria-label", "Dismiss")
      .on("click", PullRequestsMessage.Dismissed())
  )

const Unreachable = <M>(h: Html.H<M>, prs: ReadonlyArray<PrView>) => {
  const reason = prs.find((pr) => pr.unreachable !== null)?.unreachable ?? null
  return reason === null ? null : h.span.class("prs-unreachable").attr("title", reason).children("GitHub unreachable")
}

const Collapsed = (h: Html.H<PullRequestsMessage>, prs: ReadonlyArray<PrView>, open: boolean) =>
  Popover(h, {
    props: { open, side: "bottom", align: "start", sideOffset: 6 },
    onEmit: {
      RequestedOpen: () => PullRequestsMessage.RequestedOpen(),
      RequestedClose: () => PullRequestsMessage.RequestedClose(),
      Settled: () => undefined
    },
    view: (popover) =>
      h.span.class("prs-chip").children(
        popover.trigger({ element: h.button.class("tag prs-more").attr("data-tone", "neutral") }).children(`${prs.length} PRs`),
        popover.portal(h.div)?.children(
          popover.positioner(h.div).children(
            popover.popup(h.div.class("prs-popup")).children(
              popover.title(h.h2.class("prs-title")).children("Pull requests"),
              h.ul.class("prs-list").children(prs.map((pr) => h.li.key(String(pr.number)).children(Chip(h, pr))))
            )
          )
        )
      )
  })

const Model = Schema.Struct({ open: Schema.Boolean, asking: Schema.Boolean, failed: Schema.NullOr(Schema.String) })
type Model = typeof Model.Type

export const PullRequestsNoDeps = Html.component({
  name: "PullRequests",
  model: Model,
  message: PullRequestsMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: ($) => $.set({ open: false, asking: false, failed: null }).run(CheckGitHub.make({})),
  update: {
    Checked: ($) => $.model,
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    PressedAsk: ($) => {
      const view = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value : undefined
      if (view === undefined || $.model.asking || askBlocked(view.session) !== null) return $.model
      return $.evolve({ asking: true, failed: null }).run(AskForDescriptions.make({ change: changeAt(view) }))
    },
    Asked: ($) => $.evolve({ asking: false }),
    Failed: ($, { reason }) => $.evolve({ asking: false, failed: reason }),
    Dismissed: ($) => $.evolve({ failed: null })
  },
  view: (h, model) => {
    if (!AsyncResult.isSuccess(h.queries.change)) return h.span.class("prs")
    const view = h.queries.change.value
    const { prs } = view
    return h.span.class("prs").children(
      Unreachable(h, prs),
      prs.length > 1 ? Collapsed(h, prs, model.open) : prs.map((pr) => Chip(h, pr)),
      Ask(h, view, model),
      model.failed !== null && Failure(h, model.failed)
    )
  }
})

export const PullRequests = PullRequestsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(LiveChange.layer, CheckGitHub.layer, AskForDescriptions.layer).pipe(Layer.provide(ApiClient.layer))
  )
)
