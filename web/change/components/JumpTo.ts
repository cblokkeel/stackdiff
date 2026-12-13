import { Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { Place } from "../../../src/domain/comments"
import { CommentId } from "../../../src/domain/ids"

export const Jump = Schema.Struct({ count: Schema.Int, place: Schema.NullOr(Place), thread: Schema.NullOr(CommentId) })
export type Jump = typeof Jump.Type

export const JumpToMessage = UiSchema.TaggedEnum({
  PickedLines: { place: Place },
  PickedThread: { thread: CommentId, place: Schema.NullOr(Place) },
  ReachedThread: { thread: CommentId }
})

export const JumpTo = Component.define({
  name: "JumpTo",
  model: Jump,
  message: JumpToMessage,
  shares: { value: ({ model }) => model, receives: ["PickedLines", "PickedThread", "ReachedThread"] },
  restore: false
}).make({
  init: () => ({ count: 0, place: null, thread: null }),
  update: {
    PickedLines: ($, { place }) => ({ count: $.model.count + 1, place, thread: null }),
    PickedThread: ($, { thread, place }) => ({ count: $.model.count + 1, place, thread }),
    ReachedThread: ($, { thread }) => $.model.thread === thread ? { ...$.model, thread: null } : $.model
  }
})
