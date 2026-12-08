import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { CommitSha, ContentHash } from "../../../src/domain/ids"
import { ChunkDiffNoDeps } from "./ChunkDiff"

const props = { hash: ContentHash.make("hash-a"), since: null, layout: "unified", whitespace: "hide" } as const

describe("ChunkDiff", () => {
  it.effect("says when a chunk's changes are all whitespace and whitespace is hidden (S-12)", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, props)
      s.loaded("files", [])
        .expect(Locator.className("chunk-diff-note")).toHaveText("Only whitespace changed in this chunk.")
    }))

  it.effect("says when only whitespace changed since your review", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, { ...props, since: CommitSha.make("old") })
      s.loaded("files", [])
        .expect(Locator.className("chunk-diff-note")).toHaveText("Only whitespace changed since your review.")
    }))
})
