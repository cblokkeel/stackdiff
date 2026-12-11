import { Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { LineRange } from "../../../src/domain/comments"
import { CommitSha, FilePath } from "../../../src/domain/ids"

export const PickedLines = Schema.Struct({ path: FilePath, range: LineRange, head: CommitSha })
export type PickedLines = typeof PickedLines.Type

export const Asking = Schema.Struct({ lines: PickedLines, text: Schema.String })
export type Asking = typeof Asking.Type

export const AskInChatMessage = UiSchema.TaggedEnum({
  Asked: { asking: Asking },
  Took: {}
})

export const AskInChat = Component.define({
  name: "AskInChat",
  model: Schema.NullOr(Asking),
  message: AskInChatMessage,
  shares: { value: ({ model }) => model, receives: ["Asked", "Took"] },
  restore: false
}).make({
  init: () => null,
  update: {
    Asked: (_, { asking }) => asking,
    Took: () => null
  }
})
