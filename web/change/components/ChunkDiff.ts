import { FileDiff as DiffView, getSingularPatch } from "@pierre/diffs"
import { Effect, Layer, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import { type FileDiff, lineCounts } from "../../../src/domain/diff"
import { CommitSha, ContentHash } from "../../../src/domain/ids"
import { DiffSettings } from "../../../src/domain/review"
import { FileHeader } from "../../kit/FileHeader"
import { ChunkFiles } from "../queries/ChunkFiles"
import { ApiClient } from "../services/ApiClient"
import "./ChunkDiff.css"
import { toPatch } from "./patch"
import { syntaxTheme } from "./syntaxTheme"

const Layout = DiffSettings.fields.layout

const optionsFor = (layout: typeof Layout.Type) => ({
  theme: syntaxTheme,
  themeType: "dark" as const,
  diffStyle: layout,
  diffIndicators: "classic" as const,
  hunkSeparators: "metadata" as const,
  disableFileHeader: true
})

const RenderDiff = Mount.make(
  "RenderDiff",
  { args: { patch: Schema.String, layout: Layout } },
  (node: HTMLElement, _args, changes) =>
    Effect.gen(function*() {
      const view = yield* Effect.acquireRelease(
        Effect.sync(() => new DiffView(optionsFor("unified"))),
        (view) => Effect.sync(() => view.cleanUp())
      )
      yield* Stream.runForEach(changes, ({ patch, layout }) =>
        Effect.sync(() => {
          view.setOptions(optionsFor(layout))
          view.render({ fileDiff: getSingularPatch(patch), containerWrapper: node, forceRender: true })
        }))
      return Component.noop
    })
)

const shownPath = (file: FileDiff) => file._tag === "Renamed" ? `${file.from} → ${file.path}` : file.path

const File = <M>(h: Html.H<M>, file: FileDiff, layout: typeof Layout.Type) =>
  h.section.key(file.path).class("chunk-file").children(
    FileHeader(h, { path: shownPath(file), ...lineCounts([file]) }),
    h.div.class("chunk-file-diff").onMount(RenderDiff({ patch: toPatch(file), layout }))
  )

const ChunkDiffProps = Schema.Struct({
  hash: ContentHash,
  since: Schema.NullOr(CommitSha),
  ...DiffSettings.fields
})

const emptyNote = (props: typeof ChunkDiffProps.Type) => {
  if (props.whitespace === "hide") {
    return props.since === null ? "Only whitespace changed in this chunk." : "Only whitespace changed since your review."
  }
  return props.since === null ? "This chunk has no changed lines." : "Nothing changed in this chunk's files since your review."
}

export const ChunkDiffNoDeps = Html.component({
  name: "ChunkDiff",
  props: ChunkDiffProps,
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    files: {
      query: ChunkFiles,
      args: ({ props }) => ({
        params: { hash: props.hash },
        query: props.since === null ? { whitespace: props.whitespace } : { whitespace: props.whitespace, since: props.since }
      })
    }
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
      onSuccess: ({ value }) =>
        value.length === 0
          ? h.p.class("chunk-diff-note").children(emptyNote(h.props))
          : h.div.class("chunk-files").children(value.map((file) => File(h, file, h.props.layout)))
    })
})

export const ChunkDiff = ChunkDiffNoDeps.pipe(Component.provide(ChunkFiles.layer.pipe(Layer.provide(ApiClient.layer))))
