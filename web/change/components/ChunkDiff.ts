import { FileDiff as DiffView, getSingularPatch } from "@pierre/diffs"
import { Effect, Layer, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import { type FileDiff, lineCounts } from "../../../src/domain/diff"
import { ContentHash } from "../../../src/domain/ids"
import { FileHeader } from "../../kit/FileHeader"
import { ChunkFiles } from "../queries/ChunkFiles"
import { ApiClient } from "../services/ApiClient"
import "./ChunkDiff.css"
import { toPatch } from "./patch"

const onOurGround = ":host { --diffs-dark-bg: var(--color-ground); }"

const RenderDiff = Mount.make(
  "RenderDiff",
  { args: { patch: Schema.String } },
  (node: HTMLElement, _args, changes) =>
    Effect.gen(function*() {
      const view = yield* Effect.acquireRelease(
        Effect.sync(() =>
          new DiffView({
            theme: "pierre-dark",
            themeType: "dark",
            diffStyle: "unified",
            diffIndicators: "classic",
            hunkSeparators: "metadata",
            disableFileHeader: true,
            unsafeCSS: onOurGround
          })
        ),
        (view) => Effect.sync(() => view.cleanUp())
      )
      yield* Stream.runForEach(changes, ({ patch }) =>
        Effect.sync(() => view.render({ fileDiff: getSingularPatch(patch), containerWrapper: node })))
      return Component.noop
    })
)

const shownPath = (file: FileDiff) => file._tag === "Renamed" ? `${file.from} → ${file.path}` : file.path

const File = <M>(h: Html.H<M>, file: FileDiff) =>
  h.section.key(file.path).class("chunk-file").children(
    FileHeader(h, { path: shownPath(file), ...lineCounts([file]) }),
    h.div.class("chunk-file-diff").onMount(RenderDiff({ patch: toPatch(file) }))
  )

const ChunkDiffNoDeps = Html.component({
  name: "ChunkDiff",
  props: Schema.Struct({ hash: ContentHash }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    files: { query: ChunkFiles, args: ({ props }) => ({ params: { hash: props.hash } }) }
  }
}).make({
  init: () => null,
  update: {},
  view: (h) =>
    AsyncResult.match(h.queries.files, {
      onInitial: () => h.p.class("chunk-diff-note").children("Loading the diff…"),
      onFailure: (failure) =>
        h.p.class("chunk-diff-note").attr("role", "alert").children(
          Option.exists(AsyncResult.error(failure), (error) => error._tag === "ChunkNotFound")
            ? "This chunk changed. Loading the new version…"
            : "Couldn't load the diff."
        ),
      onSuccess: ({ value }) => h.div.class("chunk-files").children(value.map((file) => File(h, file)))
    })
})

export const ChunkDiff = ChunkDiffNoDeps.pipe(Component.provide(ChunkFiles.layer.pipe(Layer.provide(ApiClient.layer))))
