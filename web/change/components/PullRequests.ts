import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Popover } from "effect/ui/kit"
import type { PrStatus, PrView } from "../../../src/domain/ship"
import { TagLink, type TagTone } from "../../kit/Tag"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient } from "../services/ApiClient"
import "./PullRequests.css"

export const PullRequestsMessage = UiSchema.TaggedEnum({ Checked: {}, RequestedOpen: {}, RequestedClose: {} })
type PullRequestsMessage = typeof PullRequestsMessage.Type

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

export const PullRequestsNoDeps = Html.component({
  name: "PullRequests",
  model: Schema.Struct({ open: Schema.Boolean }),
  message: PullRequestsMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: ($) => $.set({ open: false }).run(CheckGitHub.make({})),
  update: {
    Checked: ($) => $.model,
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false })
  },
  view: (h, model) => {
    if (!AsyncResult.isSuccess(h.queries.change)) return h.span.class("prs")
    const { prs } = h.queries.change.value
    return h.span.class("prs").children(
      Unreachable(h, prs),
      prs.length > 1 ? Collapsed(h, prs, model.open) : prs.map((pr) => Chip(h, pr))
    )
  }
})

export const PullRequests = PullRequestsNoDeps.pipe(
  Component.provide(Layer.mergeAll(LiveChange.layer, CheckGitHub.layer).pipe(Layer.provide(ApiClient.layer)))
)
