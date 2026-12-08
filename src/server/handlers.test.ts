import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { HttpServer } from "effect/http"
import { HttpApiTest } from "effect/http-api"
import packageJson from "../../package.json" with { type: "json" }
import { Api } from "../api/Api"
import { Added, type FileDiff } from "../domain/diff"
import { CommitSha, ContentHash, FilePath } from "../domain/ids"
import { perFileStack } from "../domain/stack"
import { changeView } from "../domain/view"
import { ChangeState } from "./ChangeState"
import { Handlers } from "./handlers"

const addedFile = (path: string): FileDiff =>
  Added.make({
    path: FilePath.make(path),
    hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, section: "", lines: [{ kind: "add", text: path }] }]
  })

const snapshot = (head: string, files: ReadonlyArray<FileDiff>) => {
  const stack = perFileStack({ files })
  return {
    stack,
    view: changeView({ branch: "feature", base: { ref: "main", sha: CommitSha.make("base") }, head: CommitSha.make(head), stack })
  }
}

const first = snapshot("one", [addedFile("a.ts")])
const second = snapshot("two", [addedFile("b.ts")])
const third = snapshot("three", [addedFile("c.ts")])

const client = HttpApiTest.groups(Api, ["change", "system"])

const testLayer = () =>
  Layer.mergeAll(
    Handlers.pipe(Layer.provideMerge(ChangeState.layerTest(first))),
    HttpServer.layerServices
  )

const hashOf = (view: typeof first.view) => view.chunks[0]?.hash ?? ContentHash.make("none")

describe("Api handlers", () => {
  it.effect("reports the package version on health", () =>
    Effect.gen(function*() {
      const api = yield* client

      assert.deepStrictEqual(yield* api.system.health(), { version: packageJson.version })
    }).pipe(Effect.provide(testLayer())))

  it.effect("streams the current view, then each published view", () =>
    Effect.gen(function*() {
      const api = yield* client
      const state = yield* ChangeState
      const views = yield* api.change.view()
      const received = yield* views.pipe(
        Stream.tap((view) => view.head === first.view.head ? state.publish(second) : Effect.void),
        Stream.take(2),
        Stream.runCollect
      )

      const heads = received.map((view) => view.head)
      assert.deepStrictEqual(heads, [first.view.head, second.view.head])
    }).pipe(Effect.provide(testLayer())))

  it.effect("serves a chunk's files by content hash, for this push and the one before", () =>
    Effect.gen(function*() {
      const api = yield* client
      const state = yield* ChangeState
      yield* state.publish(second)

      const current = yield* api.change.chunk({ params: { hash: hashOf(second.view) } })
      const previous = yield* api.change.chunk({ params: { hash: hashOf(first.view) } })

      assert.deepStrictEqual([current, previous], [second.stack.chunks[0]?.files, first.stack.chunks[0]?.files])
    }).pipe(Effect.provide(testLayer())))

  it.effect("fails with ChunkNotFound for a hash older than one push", () =>
    Effect.gen(function*() {
      const api = yield* client
      const state = yield* ChangeState
      yield* state.publish(second)
      yield* state.publish(third)

      const error = yield* Effect.flip(api.change.chunk({ params: { hash: hashOf(first.view) } }))
      assert.strictEqual(error._tag, "ChunkNotFound")
    }).pipe(Effect.provide(testLayer())))
})
