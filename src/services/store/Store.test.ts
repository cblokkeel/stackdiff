import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ChunkId, CommitSha, ContentHash } from "../../domain/ids"
import { defaultDiffSettings, type Mark } from "../../domain/review"
import { Store } from "./Store"

const feature = { branch: "feature", base: "main" }
const other = { branch: "other", base: "main" }

const batch = ChunkId.make("file:src/batch.ts")
const commit = ChunkId.make("file:src/commit.ts")

const markAt = (chunk: ChunkId, hash: string, head = "3e1a9f0"): Mark => ({
  chunk,
  hash: ContentHash.make(hash),
  head: CommitSha.make(head)
})

describe("Store", () => {
  it.effect("keeps one mark per chunk, so marking twice is harmless", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.mark(feature, markAt(batch, "a1c9"))
      yield* store.mark(feature, markAt(batch, "a1c9"))

      assert.deepStrictEqual(yield* store.marks(feature), [markAt(batch, "a1c9")])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("replaces a chunk's mark when you mark it at a new hash", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.mark(feature, markAt(batch, "a1c9", "3e1a9f0"))
      yield* store.mark(feature, markAt(batch, "d04f", "7b2e410"))

      assert.deepStrictEqual(yield* store.marks(feature), [markAt(batch, "d04f", "7b2e410")])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("unmarks one chunk, and unmarking twice is harmless", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.mark(feature, markAt(batch, "a1c9"))
      yield* store.mark(feature, markAt(commit, "77aa"))
      yield* store.unmark(feature, batch)
      yield* store.unmark(feature, batch)

      assert.deepStrictEqual(yield* store.marks(feature), [markAt(commit, "77aa")])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("keeps each change's marks apart, detached HEAD included", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const detached = { branch: null, base: "main" }
      yield* store.mark(feature, markAt(batch, "a1c9"))
      yield* store.mark(detached, markAt(batch, "ffff"))

      assert.deepStrictEqual(
        [yield* store.marks(feature), yield* store.marks(other), yield* store.marks(detached)],
        [[markAt(batch, "a1c9")], [], [markAt(batch, "ffff")]]
      )
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("starts with the default diff settings and replaces them whole", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const before = yield* store.diffSettings
      yield* store.setDiffSettings({ layout: "split", whitespace: "hide" })

      assert.deepStrictEqual([before, yield* store.diffSettings], [
        defaultDiffSettings,
        { layout: "split", whitespace: "hide" }
      ])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("keeps marks and settings after the database is opened again", () =>
    Effect.gen(function*() {
      const directory = mkdtempSync(join(tmpdir(), "stackdiff-store-"))
      const layer = () => Store.layerAt(join(directory, "review.db"))
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(directory, { recursive: true, force: true })))

      yield* Effect.gen(function*() {
        const store = yield* Store
        yield* store.mark(feature, markAt(batch, "a1c9"))
        yield* store.setDiffSettings({ layout: "split", whitespace: "show" })
      }).pipe(Effect.provide(layer()))

      const reopened = yield* Effect.gen(function*() {
        const store = yield* Store
        return [yield* store.marks(feature), yield* store.diffSettings] as const
      }).pipe(Effect.provide(layer()))

      assert.deepStrictEqual(reopened, [[markAt(batch, "a1c9")], { layout: "split", whitespace: "show" }])
    }).pipe(Effect.scoped))
})
