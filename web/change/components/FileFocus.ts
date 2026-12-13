import { Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { ChunkId, FilePath } from "../../../src/domain/ids"

export const FileInChunk = Schema.Struct({ chunk: ChunkId, path: FilePath })
export type FileInChunk = typeof FileInChunk.Type

export const FileFocusState = Schema.Struct({ reading: Schema.NullOr(FileInChunk), jump: Schema.NullOr(FileInChunk) })
export type FileFocusState = typeof FileFocusState.Type

export const FileFocusMessage = UiSchema.TaggedEnum({
  Reached: { file: FileInChunk },
  Picked: { file: FileInChunk },
  Landed: {}
})

export const FileFocus = Component.define({
  name: "FileFocus",
  model: FileFocusState,
  message: FileFocusMessage,
  shares: { value: ({ model }) => model, receives: ["Reached", "Picked", "Landed"] },
  restore: false
}).make({
  init: () => ({ reading: null, jump: null }),
  update: {
    Reached: ($, { file }) => $.evolve({ reading: file }),
    Picked: ($, { file }) => $.evolve({ jump: file }),
    Landed: ($) => $.evolve({ jump: null })
  }
})
