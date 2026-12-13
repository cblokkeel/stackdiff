import { Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { Place } from "../../../src/domain/comments"

export const LinesJump = Schema.Struct({ place: Schema.NullOr(Place), count: Schema.Int })
export type LinesJump = typeof LinesJump.Type

export const JumpToLinesMessage = UiSchema.TaggedEnum({
  Picked: { place: Place }
})

export const JumpToLines = Component.define({
  name: "JumpToLines",
  model: LinesJump,
  message: JumpToLinesMessage,
  shares: { value: ({ model }) => model, receives: ["Picked"] },
  restore: false
}).make({
  init: () => ({ place: null, count: 0 }),
  update: {
    Picked: ($, { place }) => ({ place, count: $.model.count + 1 })
  }
})
