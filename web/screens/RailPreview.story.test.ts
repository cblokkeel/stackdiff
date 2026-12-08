import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Story } from "effect/ui/testing"
import { RailPreview, RailPreviewMessage } from "./RailPreview"

describe("RailPreview", () => {
  it.effect("moves the current chunk to the one pressed", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(RailPreview, {})
      assert.strictEqual(s.model.current, 3)

      s.send(RailPreviewMessage.PressedChunk({ index: 0 }))

      assert.strictEqual(s.model.current, 0)
    }))
})
