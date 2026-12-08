import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ChunkId } from "../../src/domain/ids"
import { firstToReview } from "../../src/domain/review"
import { LiveChange } from "../change/queries/LiveChange"
import { ApiClient } from "../change/services/ApiClient"
import { NoChanges } from "../components/EmptyState"
import { AppNavigation } from "../routes"

const IndexPageMessage = UiSchema.TaggedEnum({
  FoundLanding: { id: ChunkId }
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
        const landing = AsyncResult.isSuccess(result) ? firstToReview(result.value.chunks) : undefined
        return landing === undefined ? undefined : IndexPageMessage.FoundLanding({ id: landing })
      }
    }
  }
}).make({
  init: () => null,
  update: {
    FoundLanding: ($, { id }) => $.run(AppNavigation.Chunk.replace({ params: { id } }).pipe(Command.asNoop))
  },
  head: () => [Head.title("Review")],
  view: (h) =>
    AsyncResult.isSuccess(h.queries.change) && h.queries.change.value.chunks.length === 0
      ? NoChanges(h, h.queries.change.value)
      : h.p.class("page-note").children("Loading the change…")
})

export const IndexPage = IndexPageNoDeps.pipe(Component.provide(LiveChange.layer.pipe(Layer.provide(ApiClient.layer))))
