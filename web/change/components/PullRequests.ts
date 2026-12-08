import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { PrStatus, PrView } from "../../../src/domain/ship"
import { TagLink, type TagTone } from "../../kit/Tag"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient } from "../services/ApiClient"
import "./PullRequests.css"

export const PullRequestsMessage = UiSchema.TaggedEnum({ Checked: {} })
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

const Chip = (h: Html.H<PullRequestsMessage>, pr: PrView) => {
  const { tone, label } = statusTag(pr.status)
  return h.span.key(String(pr.number)).class("prs-chip").children(
    TagLink(h, { tone, label: `#${pr.number} ${label}`, href: pr.url })
  )
}

const Unreachable = (h: Html.H<PullRequestsMessage>, prs: ReadonlyArray<PrView>) => {
  const reason = prs.find((pr) => pr.unreachable !== null)?.unreachable ?? null
  return reason === null ? null : h.span.class("prs-unreachable").attr("title", reason).children("GitHub unreachable")
}

export const PullRequestsNoDeps = Html.component({
  name: "PullRequests",
  model: Schema.Null,
  message: PullRequestsMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: ($) => $.set(null).run(CheckGitHub.make({})),
  update: ($) => $.model,
  view: (h) =>
    h.span.class("prs").children(
      AsyncResult.isSuccess(h.queries.change) && [
        Unreachable(h, h.queries.change.value.prs),
        ...h.queries.change.value.prs.map((pr) => Chip(h, pr))
      ]
    )
})

export const PullRequests = PullRequestsNoDeps.pipe(
  Component.provide(Layer.mergeAll(LiveChange.layer, CheckGitHub.layer).pipe(Layer.provide(ApiClient.layer)))
)
