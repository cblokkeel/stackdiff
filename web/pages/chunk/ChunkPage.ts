import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head } from "effect/ui"
import { Html } from "effect/ui/html"
import { ChunkId } from "../../../src/domain/ids"
import type { ChangeView, ChunkSummary } from "../../../src/domain/view"
import { ChunkDiff } from "../../change/components/ChunkDiff"
import { LiveChange } from "../../change/queries/LiveChange"
import { ApiClient } from "../../change/services/ApiClient"
import { EmptyState, NoChanges } from "../../components/EmptyState"
import { AppRoute } from "../../routes"
import "./ChunkPage.css"

const twoDigits = (num: number) => String(num).padStart(2, "0")

const ChunkHeading = <M>(h: Html.H<M>, chunk: ChunkSummary, total: number) =>
  h.header.class("chunk-head").children(
    h.div.class("chunk-num").children(
      h.span.class("chunk-num-big").children(twoDigits(chunk.num)),
      h.span.class("chunk-num-of").children(`/${twoDigits(total)}`)
    ),
    h.div.class("chunk-titles").children(
      h.h1.class("chunk-title").children(chunk.title),
      h.div.class("chunk-meta").children(
        h.span(chunk.files[0]?.path ?? ""),
        h.span(
          h.span.class("chunk-add").children(`+${chunk.adds}`),
          " ",
          h.span.class("chunk-del").children(`−${chunk.dels}`)
        )
      )
    )
  )

const Missing = <M>(h: Html.H<M>, view: ChangeView) => {
  const first = view.chunks[0]
  if (first === undefined) return NoChanges(h, view)
  return EmptyState(h, {
    title: "This chunk no longer exists",
    children: [
      "Its file is no longer part of the change. ",
      h.a.attr("href", AppRoute.Chunk.href({ params: { id: first.id } })).children("Go to the first chunk")
    ]
  })
}

const chunkOf = (view: ChangeView, id: ChunkId) => view.chunks.find((chunk) => chunk.id === id)

export const ChunkPageNoDeps = Html.component({
  name: "ChunkPage",
  props: Schema.Struct({ id: ChunkId }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: () => null,
  update: {},
  head: ({ props, queries }) => [
    Head.title(
      AsyncResult.isSuccess(queries.change)
        ? chunkOf(queries.change.value, props.id)?.title ?? "Missing chunk"
        : "Loading…"
    )
  ],
  view: (h) =>
    AsyncResult.match(h.queries.change, {
      onInitial: () => h.p.class("page-note").children("Loading the change…"),
      onFailure: () => h.p.class("page-note").attr("role", "alert").children("Lost the connection to stackdiff."),
      onSuccess: ({ value: view }) => {
        const chunk = chunkOf(view, h.props.id)
        if (chunk === undefined) return Missing(h, view)
        return h.article.class("chunk").children(
          ChunkHeading(h, chunk, view.chunks.length),
          ChunkDiff(h, { key: chunk.hash, props: { hash: chunk.hash } })
        )
      }
    })
})

export const ChunkPage = ChunkPageNoDeps.pipe(Component.provide(LiveChange.layer.pipe(Layer.provide(ApiClient.layer))))
