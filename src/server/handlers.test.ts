import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Ref, Stream } from "effect"
import { HttpServer } from "effect/http"
import { HttpApiTest } from "effect/http-api"
import { TestClock } from "effect/testing"
import packageJson from "../../package.json" with { type: "json" }
import { Api } from "../api/Api"
import { Added, type FileDiff, Modified } from "../domain/diff"
import { CommitSha, FilePath } from "../domain/ids"
import type { ChunkSummary } from "../domain/view"
import { Git, type TestRepo } from "../services/git/Git"
import { Store } from "../services/store/Store"
import { Handlers } from "./handlers"
import { ChangeState } from "./ChangeState"

const addedFile = (path: string, text = path): FileDiff =>
  Added.make({
    path: FilePath.make(path),
    hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, section: "", lines: [{ kind: "add", text }] }]
  })

const edit = Modified.make({
  path: FilePath.make("a.ts"),
  hunks: [{
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
    section: "",
    lines: [{ kind: "del", text: "a.ts" }, { kind: "add", text: "a.ts!" }]
  }]
})

const first: TestRepo = {
  head: CommitSha.make("one"),
  mergeBase: CommitSha.make("base"),
  branch: "feature",
  diff: { files: [addedFile("a.ts"), addedFile("b.ts")] }
}
const second: TestRepo = {
  ...first,
  head: CommitSha.make("two"),
  diff: { files: [addedFile("a.ts", "a.ts!"), addedFile("b.ts")] },
  diffsSince: new Map([[first.head, { files: [edit] }]])
}
const third: TestRepo = { ...second, head: CommitSha.make("three"), diff: { files: [addedFile("c.ts")] } }

const client = HttpApiTest.groups(Api, ["change", "system"])

const testLayer = (repo: Ref.Ref<TestRepo>) =>
  Layer.mergeAll(
    Handlers.pipe(
      Layer.provide(ChangeState.layer({ baseRef: "main" })),
      Layer.provide([Git.layerTest(repo), Store.layerMemory])
    ),
    HttpServer.layerServices
  )

const withRepo = <A, E, R>(effect: (repo: Ref.Ref<TestRepo>) => Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    const repo = yield* Ref.make(first)
    return yield* effect(repo).pipe(Effect.provide(testLayer(repo)))
  })

const commit = (repo: Ref.Ref<TestRepo>, next: TestRepo) =>
  Ref.set(repo, next).pipe(Effect.andThen(TestClock.adjust("1 second")))

const latestView = Effect.gen(function*() {
  const api = yield* client
  const views = yield* api.change.view()
  return yield* views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
})

const markOf = (chunk: ChunkSummary, head: CommitSha) => ({ chunk: chunk.id, hash: chunk.hash, head })

describe("Api handlers", () => {
  it.effect("reports the package version on health", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client

        assert.deepStrictEqual(yield* api.system.health(), { version: packageJson.version })
      })
    ))

  it.effect("streams the current view, then each new one", () =>
    withRepo((repo) =>
      Effect.gen(function*() {
        const api = yield* client
        const views = yield* api.change.view()
        const received = yield* views.pipe(
          Stream.tap((view) => view.head === first.head ? commit(repo, second) : Effect.void),
          Stream.take(2),
          Stream.runCollect
        )

        assert.deepStrictEqual(received.map((view) => view.head), [first.head, second.head])
      })
    ))

  it.effect("marks and unmarks a chunk, and retrying either is harmless", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const [a] = (yield* latestView).chunks
        const states = []

        yield* api.change.mark({ payload: markOf(a!, first.head) })
        yield* api.change.mark({ payload: markOf(a!, first.head) })
        states.push((yield* latestView).progress)
        yield* api.change.unmark({ payload: { chunk: a!.id } })
        yield* api.change.unmark({ payload: { chunk: a!.id } })
        states.push((yield* latestView).progress)

        assert.deepStrictEqual(states, [{ reviewed: 1, total: 2 }, { reviewed: 0, total: 2 }])
      })
    ))

  it.effect("pushes the new view to every open stream when a chunk is marked", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const [a] = (yield* latestView).chunks
        const views = yield* api.change.view()
        const received = yield* views.pipe(
          Stream.tap((view) =>
            view.progress.reviewed === 0 ? api.change.mark({ payload: markOf(a!, first.head) }) : Effect.void
          ),
          Stream.take(2),
          Stream.runCollect
        )

        assert.deepStrictEqual(received.map((view) => view.chunks[0]?.review._tag), ["Unreviewed", "Reviewed"])
      })
    ))

  it.effect("replaces the diff settings whole", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const before = (yield* latestView).settings
        yield* api.change.setDiffSettings({ payload: { layout: "split", whitespace: "hide" } })

        assert.deepStrictEqual([before, (yield* latestView).settings], [
          { layout: "unified", whitespace: "show" },
          { layout: "split", whitespace: "hide" }
        ])
      })
    ))

  it.effect("serves a chunk's files by content hash, for this view and the one before", () =>
    withRepo((repo) =>
      Effect.gen(function*() {
        const api = yield* client
        const old = (yield* latestView).chunks[0]!
        yield* commit(repo, second)
        const current = (yield* latestView).chunks[0]!
        const full = { whitespace: "show" } as const

        assert.deepStrictEqual(
          [
            yield* api.change.chunk({ params: { hash: current.hash }, query: full }),
            yield* api.change.chunk({ params: { hash: old.hash }, query: full })
          ],
          [[addedFile("a.ts", "a.ts!")], [addedFile("a.ts")]]
        )
      })
    ))

  it.effect("serves what changed in a chunk since the head it was reviewed at", () =>
    withRepo((repo) =>
      Effect.gen(function*() {
        const api = yield* client
        yield* commit(repo, second)
        const current = (yield* latestView).chunks[0]!

        const interdiff = yield* api.change.chunk({
          params: { hash: current.hash },
          query: { whitespace: "show", since: first.head }
        })

        assert.deepStrictEqual(interdiff, [edit])
      })
    ))

  it.effect("fails with ChunkNotFound for a hash older than one push", () =>
    withRepo((repo) =>
      Effect.gen(function*() {
        const api = yield* client
        const old = (yield* latestView).chunks[0]!
        yield* commit(repo, second)
        yield* commit(repo, third)

        const error = yield* Effect.flip(api.change.chunk({ params: { hash: old.hash }, query: { whitespace: "show" } }))
        assert.strictEqual(error._tag, "ChunkNotFound")
      })
    ))
})
