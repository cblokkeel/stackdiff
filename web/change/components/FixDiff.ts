import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { isOnPaths } from "../../../src/domain/comments"
import { lineCounts } from "../../../src/domain/diff"
import { FilePath, ReplyId } from "../../../src/domain/ids"
import { DiffSettings } from "../../../src/domain/review"
import { FileHeader } from "../../kit/FileHeader"
import { FixFiles } from "../queries/FixFiles"
import { ApiClient } from "../services/ApiClient"
import { DiffsContainer, RenderDiff, shownPath } from "./ChunkDiff"
import "./FixDiff.css"

const FixDiffMessage = UiSchema.TaggedEnum({
  ToggledFile: { path: FilePath }
})

export const FixDiffNoDeps = Html.component({
  name: "FixDiff",
  props: Schema.Struct({
    reply: ReplyId,
    only: Schema.NullOr(Schema.Array(FilePath)),
    layout: DiffSettings.fields.layout
  }),
  model: Schema.Struct({ collapsed: Schema.Array(FilePath) }),
  message: FixDiffMessage,
  queries: {
    files: { query: FixFiles, args: ({ props }) => ({ params: { reply: props.reply } }) }
  }
}).make({
  init: () => ({ collapsed: [] }),
  update: {
    ToggledFile: ($, { path }) =>
      $.evolve({
        collapsed: $.model.collapsed.includes(path)
          ? $.model.collapsed.filter((collapsed) => collapsed !== path)
          : [...$.model.collapsed, path]
      })
  },
  view: (h, model) =>
    AsyncResult.match(h.queries.files, {
      onInitial: () => h.p.class("fix-note").children("Loading the fix…"),
      onFailure: () => h.p.class("fix-note").attr("role", "alert").children("Couldn't load the fix."),
      onSuccess: ({ value }) => {
        const { only, layout } = h.props
        const files = only === null ? value : value.filter(({ file }) => isOnPaths(file, only))
        if (files.length === 0) return h.p.class("fix-note").children("No code changed.")
        return h.div.class("fix-files").attr("data-whole", `${only === null}`).children(
          files.map((chunkFile) => {
            const { file } = chunkFile
            const collapsed = model.collapsed.includes(file.path)
            return h.section.key(file.path).class("fix-file").children(
              only === null && FileHeader(h, {
                path: shownPath(file),
                ...lineCounts([file]),
                untracked: false,
                collapsed,
                onToggle: FixDiffMessage.ToggledFile({ path: file.path })
              }),
              DiffsContainer(h).class("chunk-file-diff").attr("hidden", collapsed ? "hidden" : undefined).onMount(
                RenderDiff({ file: chunkFile, layout, selectable: false, annotations: [], selection: null, reveal: null, jump: 0 })
                  .pipe(Mount.map(() => Component.noop))
              )
            )
          })
        )
      }
    })
})

export const FixDiff = FixDiffNoDeps.pipe(Component.provide(FixFiles.layer.pipe(Layer.provide(ApiClient.layer))))
