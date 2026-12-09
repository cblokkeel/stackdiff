import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { ChunkId } from "../../../src/domain/ids"
import type { Overview } from "../../../src/domain/plan"
import { ChangeAt, firstToApprove } from "../../../src/domain/review"
import { changeAt, type ChangeView } from "../../../src/domain/view"
import { RemovedChunkComments } from "../../change/components/RemovedChunkComments"
import { DrawWiring, toMermaid } from "../../change/components/WiringDiagram"
import { LiveChange } from "../../change/queries/LiveChange"
import { ApiClient } from "../../change/services/ApiClient"
import { RecordVisit } from "../../change/services/RecordVisit"
import { CodeText } from "../../components/CodeText"
import { EmptyState } from "../../components/EmptyState"
import { ButtonLink } from "../../kit/Button"
import { twoDigits } from "../../kit/ChunkRow"
import { Handoff } from "../../kit/Handoff"
import { AppRoute } from "../../routes"
import "./OverviewPage.css"

const numbering = (view: ChangeView) => (id: ChunkId) => {
  const chunk = view.chunks.find((candidate) => candidate.id === id)
  return chunk === undefined ? "not in the stack" : twoDigits(chunk.num)
}

const Legend = <M>(h: Html.H<M>) =>
  h.span.class("overview-legend").children(
    h.span.class("overview-key").attr("data-kind", "chunk").children("in this change"),
    h.span.class("overview-key").attr("data-kind", "outside").children("existing code"),
    h.span.class("overview-key").attr("data-kind", "removed").children("removed")
  )

const WritePath = <M>(h: Html.H<M>, overview: Overview, numberOf: (id: ChunkId) => string) =>
  overview.wiring.nodes.length > 0 &&
  h.section.class("overview-section").attr("aria-label", "Write path").children(
    h.div.class("overview-section-head").children(h.span.class("overview-label").children("Write path"), Legend(h)),
    h.div.class("wiring").onMount(DrawWiring({ source: toMermaid(overview.wiring, numberOf) }))
  )

const Handoffs = <M>(h: Html.H<M>, overview: Overview, numberOf: (id: ChunkId) => string) =>
  overview.handoffs.length > 0 &&
  h.section.class("overview-section").attr("aria-label", "Handoffs between chunks").children(
    h.div.class("overview-label").children("Handoffs between chunks"),
    h.div.class("overview-handoffs").children(
      overview.handoffs.map((handoff) =>
        h.div.key(handoff.symbol).children(
          Handoff(h, {
            symbol: handoff.symbol,
            from: numberOf(handoff.from),
            to: handoff.to.map(numberOf).join(" · "),
            note: handoff.note
          })
        )
      )
    )
  )

const Continue = <M>(h: Html.H<M>, view: ChangeView) => {
  const first = firstToApprove(view.chunks)
  const next = view.chunks.find((chunk) => chunk.id === first)
  return next !== undefined &&
    h.div.class("overview-actions").children(
      ButtonLink(h, {
        tone: "primary",
        label: `Continue with chunk ${twoDigits(next.num)}`,
        kbd: "J",
        href: AppRoute.Chunk.href({ params: { id: next.id } })
      })
    )
}

const NoOverview = <M>(h: Html.H<M>) =>
  EmptyState(h, {
    title: "No overview for this change",
    children: [
      "The agent's plan has no overview notes. ",
      h.a.attr("href", AppRoute.Index.href()).children("Go to the review")
    ]
  })

const OverviewPageMessage = UiSchema.TaggedEnum({
  SawChange: { change: ChangeAt }
})

export const OverviewPageNoDeps = Html.component({
  name: "OverviewPage",
  model: Schema.Struct({ visited: Schema.Boolean }),
  message: OverviewPageMessage,
  queries: {
    change: {
      query: LiveChange,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? OverviewPageMessage.SawChange({ change: changeAt(result.value) }) : undefined
    }
  }
}).make({
  init: () => ({ visited: false }),
  update: {
    SawChange: ($, { change }) =>
      $.model.visited
        ? $.model
        : $.evolve({ visited: true }).run(RecordVisit.make({ write: { change, page: { _tag: "Overview" } } }))
  },
  head: ({ queries }) => [
    Head.title(AsyncResult.isSuccess(queries.change) ? queries.change.value.overview?.headline ?? "Overview" : "Overview")
  ],
  view: (h) =>
    AsyncResult.match(h.queries.change, {
      onInitial: () => h.p.class("page-note").children("Loading the change…"),
      onFailure: () => h.p.class("page-note").attr("role", "alert").children("Lost the connection to stackdiff."),
      onSuccess: ({ value: view }) => {
        const { overview } = view
        if (overview === null) return NoOverview(h)
        const numberOf = numbering(view)
        return h.article.class("overview").children(
          h.div.class("overview-label").children("Overview"),
          h.h1.class("overview-headline").children(overview.headline),
          overview.paragraph !== "" && h.p.class("overview-paragraph").children(CodeText(h, overview.paragraph)),
          WritePath(h, overview, numberOf),
          Handoffs(h, overview, numberOf),
          RemovedChunkComments(h, view),
          Continue(h, view)
        )
      }
    })
})

export const OverviewPage = OverviewPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(LiveChange.layer, RecordVisit.layer).pipe(Layer.provide(ApiClient.layer)))
)
