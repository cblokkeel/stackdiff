import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ChunkRow, type ChunkRowState } from "../ui/ChunkRow"
import "./RailPreview.css"

const chunks = [
  { title: "Introduce WriteBatch type", files: 2, adds: 38, dels: 0 },
  { title: "Queue writes instead of flushing", files: 3, adds: 24, dels: 17 },
  { title: "Validate draft before commit", files: 2, adds: 31, dels: 4 },
  { title: "Atomic swap on commit", files: 3, adds: 19, dels: 8 },
  { title: "Broadcast morph to viewers", files: 2, adds: 22, dels: 11 }
]

export const RailPreviewMessage = UiSchema.TaggedEnum({
  PressedChunk: { index: Schema.Int }
})

const stateOf = (index: number, current: number): ChunkRowState => {
  if (index === current) return "current"
  return index < current ? "reviewed" : "unreviewed"
}

export const RailPreview = Html.component({
  name: "RailPreview",
  model: Schema.Struct({ current: Schema.Int }),
  message: RailPreviewMessage
}).make({
  init: () => ({ current: 3 }),
  update: {
    PressedChunk: ($, { index }) => $.evolve({ current: index })
  },
  view: (h, model) =>
    h.nav.class("rail-preview").children(
      chunks.map((chunk, index) =>
        ChunkRow(h, { state: stateOf(index, model.current), num: index + 1, ...chunk })
          .on("click", RailPreviewMessage.PressedChunk({ index }))
      )
    )
})
