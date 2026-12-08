import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ChunkId } from "../../src/domain/ids"
import { landing } from "../../src/domain/view"
import { LiveChange } from "../change/queries/LiveChange"
import { ApiClient } from "../change/services/ApiClient"
import { NoChanges } from "../components/EmptyState"
import { AppNavigation } from "../routes"

const IndexPageMessage = UiSchema.TaggedEnum({
  FoundOverview: {},
  FoundChunk: { id: ChunkId }
})

export const IndexPageNoDeps = Html.component({
  name: "IndexPage",
  model: Schema.Null,
  message: IndexPageMessage,
  queries: {
    change: {
      query: LiveChange,
      args: () => ({}),
      onChange: (result) => {
        const target = AsyncResult.isSuccess(result) ? landing(result.value) : undefined
        if (target === undefined) return undefined
        return target._tag === "Overview" ? IndexPageMessage.FoundOverview() : IndexPageMessage.FoundChunk({ id: target.id })
      }
    }
  }
}).make({
  init: () => null,
  update: {
    FoundOverview: ($) => $.run(AppNavigation.Overview.replace().pipe(Command.asNoop)),
    FoundChunk: ($, { id }) => $.run(AppNavigation.Chunk.replace({ params: { id } }).pipe(Command.asNoop))
  },
  head: () => [Head.title("Review")],
  view: (h) =>
    AsyncResult.isSuccess(h.queries.change) && h.queries.change.value.chunks.length === 0
      ? NoChanges(h, h.queries.change.value)
      : h.p.class("page-note").children("Loading the change…")
})

export const IndexPage = IndexPageNoDeps.pipe(Component.provide(LiveChange.layer.pipe(Layer.provide(ApiClient.layer))))
