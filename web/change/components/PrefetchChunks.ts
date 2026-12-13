import { Layer, Schema } from "effect"
import { Component } from "effect/ui"
import { Html } from "effect/ui/html"
import { ChunkFiles, ChunkFilesArgs, PrefetchChunkFiles } from "../queries/ChunkFiles"
import { ApiClient } from "../services/ApiClient"

export const PrefetchChunksNoDeps = Html.component({
  name: "PrefetchChunks",
  props: Schema.Struct({ chunks: Schema.Array(ChunkFilesArgs) }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: ($) => $.set(null).run(PrefetchChunkFiles.make({ chunks: $.props.chunks })),
  update: {},
  view: (h) => h.span.attr("hidden", "")
})

export const PrefetchChunks = PrefetchChunksNoDeps.pipe(
  Component.provide(PrefetchChunkFiles.layer.pipe(Layer.provide(ChunkFiles.layer), Layer.provide(ApiClient.layer)))
)
