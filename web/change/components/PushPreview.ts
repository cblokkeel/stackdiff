import { Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { PrNumber } from "../../../src/domain/ids"

export const PushPreviewMessage = UiSchema.TaggedEnum({
  Hovered: { number: PrNumber },
  Left: {}
})

export const PushPreview = Component.define({
  name: "PushPreview",
  model: Schema.NullOr(PrNumber),
  message: PushPreviewMessage,
  shares: { value: ({ model }) => model, receives: ["Hovered", "Left"] },
  restore: false
}).make({
  init: () => null,
  update: {
    Hovered: (_, { number }) => number,
    Left: () => null
  }
})
