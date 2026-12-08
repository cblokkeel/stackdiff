import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Layer, Ref, Stream } from "effect"
import { TestClock } from "effect/testing"
import { Added, type FileDiff, Modified } from "../domain/diff"
import { ApprovalId, ChunkId, CommentId, CommitSha, FilePath, SendId } from "../domain/ids"
import { Git, type TestRepo } from "../services/git/Git"
import { StackTool } from "../services/stack-tool/StackTool"
import { Store } from "../services/store/Store"
import { ChangeState } from "./ChangeState"

const file = (path: string, text: string): FileDiff =>
  Added.make({
    path: FilePath.make(path),
    hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, section: "", lines: [{ kind: "add", text }] }]
  })

const before: TestRepo = {
  head: CommitSha.make("one"),
  mergeBase: CommitSha.make("base"),
  branch: "feature",
  diff: { files: [file("a.ts", "a"), file("b.ts", "b")] }
}

const fixOfA = Modified.make({
  path: FilePath.make("a.ts"),
  hunks: [{
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
    section: "",
    lines: [{ kind: "del", text: "a" }, { kind: "add", text: "a2" }]
  }]
})

const after: TestRepo = {
  ...before,
  head: CommitSha.make("two"),
  diff: { files: [file("a.ts", "a2"), file("b.ts", "b")] },
  diffsSince: new Map([[before.head, { files: [fixOfA] }]])
}

const live = (repo: Ref.Ref<TestRepo>) =>
  ChangeState.layer({ baseRef: "main" }).pipe(Layer.provide([Git.layerTest(repo), Store.layerMemory, StackTool.layerTest({})]))

const commit = (repo: Ref.Ref<TestRepo>, next: TestRepo) =>
  Ref.set(repo, next).pipe(Effect.andThen(TestClock.adjust("1 second")))

describe("ChangeState", () => {
  it.effect("publishes a new view when a new commit lands", () =>
    Effect.gen(function*() {
      const repo = yield* Ref.make(before)
      const changed = { ...after, diff: { files: [...after.diff.files, file("c.ts", "c")] } }

      const views = yield* Effect.gen(function*() {
        const state = yield* ChangeState
        return yield* state.views.pipe(
          Stream.tap((view) => view.head === before.head ? commit(repo, changed) : Effect.void),
          Stream.take(2),
          Stream.runCollect
        )
      }).pipe(Effect.provide(live(repo)))

      assert.deepStrictEqual(views.map((view) => [view.base.ref, view.head, view.chunks.length]), [
        ["main", "one", 2],
        ["main", "two", 3]
      ])
    }))

  it.effect("flips a reviewed chunk to changed with its interdiff, and keeps the others reviewed (S-26)", () =>
    Effect.gen(function*() {
      const repo = yield* Ref.make(before)

      const view = yield* Effect.gen(function*() {
        const state = yield* ChangeState
        const first = yield* state.views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
        for (const chunk of first.chunks) yield* state.mark({ change: { branch: "feature", base: "main", head: first.head }, chunk: chunk.id, hash: chunk.hash })
        yield* commit(repo, after)
        return yield* state.views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
      }).pipe(Effect.provide(live(repo)))

      assert.deepStrictEqual(view.chunks.map((chunk) => [chunk.title, chunk.review]), [
        ["a.ts", { _tag: "Changed", since: before.head, interdiff: { adds: 1, dels: 1 } }],
        ["b.ts", { _tag: "Reviewed" }]
      ])
      assert.deepStrictEqual(view.progress, { reviewed: 1, total: 2 })
    }))

  it.effect("keeps a chunk reviewed when a rebase leaves its content as it was (R04)", () =>
    Effect.gen(function*() {
      const repo = yield* Ref.make(before)
      const rebased = { ...before, head: CommitSha.make("rebased"), mergeBase: CommitSha.make("newer-main") }

      const view = yield* Effect.gen(function*() {
        const state = yield* ChangeState
        const first = yield* state.views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
        for (const chunk of first.chunks) yield* state.mark({ change: { branch: "feature", base: "main", head: first.head }, chunk: chunk.id, hash: chunk.hash })
        yield* commit(repo, rebased)
        return yield* state.views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
      }).pipe(Effect.provide(live(repo)))

      assert.deepStrictEqual([view.head, view.progress], [rebased.head, { reviewed: 2, total: 2 }])
    }))

  it.effect("keeps Approved through a rebase that leaves the content as it was, and drops it on a real change", () =>
    Effect.gen(function*() {
      const repo = yield* Ref.make(before)
      const rebased = { ...before, head: CommitSha.make("rebased"), mergeBase: CommitSha.make("newer-main") }

      const states = yield* Effect.gen(function*() {
        const state = yield* ChangeState
        const latest = state.views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
        const first = yield* latest
        yield* state.approve({
          change: { branch: "feature", base: "main", head: first.head },
          id: ApprovalId.make("a1"),
          approved: first.head,
          summary: null
        })
        yield* commit(repo, rebased)
        const afterRebase = (yield* latest).review
        yield* commit(repo, { ...after, mergeBase: rebased.mergeBase })
        return [afterRebase, (yield* latest).review]
      }).pipe(Effect.provide(live(repo)))

      assert.deepStrictEqual(states, [{ _tag: "Approved", head: before.head, openComments: 0 }, { _tag: "Unreviewed" }])
    }))

  it.effect("says the interdiff is unknown when the reviewed commit is gone", () =>
    Effect.gen(function*() {
      const repo = yield* Ref.make(before)

      const view = yield* Effect.gen(function*() {
        const state = yield* ChangeState
        const first = yield* state.views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
        const a = first.chunks[0]!
        yield* state.mark({ change: { branch: "feature", base: "main", head: CommitSha.make("gone") }, chunk: a.id, hash: a.hash })
        yield* commit(repo, after)
        return yield* state.views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
      }).pipe(Effect.provide(live(repo)))

      assert.deepStrictEqual(view.chunks[0]?.review, { _tag: "Changed", since: CommitSha.make("gone"), interdiff: null })
    }))
  it.effect("keeps a write made while a new commit is being read (the sync and writes take turns)", () =>
    Effect.gen(function*() {
      const repo = yield* Ref.make(before)
      const waiting = yield* Deferred.make<void>()
      const stored = yield* Deferred.make<void>()
      const b = ChunkId.make("file:b.ts")
      const interdiffWaitsForTheWrite = Layer.effect(
        Git,
        Effect.map(Git, (git) =>
          Git.of({
            ...git,
            diff: (range) =>
              range.paths === undefined ? git.diff(range) : Deferred.succeed(waiting, undefined).pipe(
                Effect.andThen(Deferred.await(stored)),
                Effect.andThen(Effect.yieldNow),
                Effect.andThen(git.diff(range))
              )
          }))
      ).pipe(Layer.provide(Git.layerTest(repo)))
      const markOfBSignals = Layer.effect(
        Store,
        Effect.map(Store, (store) =>
          Store.of({
            ...store,
            mark: (change, mark) =>
              store.mark(change, mark).pipe(
                Effect.andThen(mark.chunk === b ? Deferred.succeed(stored, undefined) : Effect.void)
              )
          }))
      ).pipe(Layer.provide(Store.layerMemory))

      const view = yield* Effect.gen(function*() {
        const state = yield* ChangeState
        const first = yield* state.views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
        const change = { branch: "feature", base: "main", head: first.head }
        const [a, bAtOne] = first.chunks
        yield* state.mark({ change, chunk: a!.id, hash: a!.hash })
        yield* commit(repo, after)
        yield* Deferred.await(waiting)
        yield* state.mark({ change, chunk: b, hash: bAtOne!.hash })
        return yield* state.views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
      }).pipe(Effect.provide(ChangeState.layer({ baseRef: "main" }).pipe(
        Layer.provide([interdiffWaitsForTheWrite, markOfBSignals, StackTool.layerTest({})])
      )))

      assert.deepStrictEqual([view.head, view.chunks.map((chunk) => chunk.review._tag)], [
        after.head,
        ["Changed", "Reviewed"]
      ])
    }))
  it.effect("keeps a comment in place when git can't follow it to a new commit, and doesn't mark it outdated", () =>
    Effect.gen(function*() {
      const repo = yield* Ref.make(before)
      const gitFails = { ...after, diffsSince: new Map() }
      const gitWorks = { ...after, head: CommitSha.make("three") }

      const states = yield* Effect.gen(function*() {
        const state = yield* ChangeState
        const first = yield* state.views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
        const b = first.chunks[1]!
        yield* state.comment({
          change: { branch: "feature", base: "main", head: first.head },
          id: CommentId.make("c1"),
          chunk: b.id,
          path: FilePath.make("b.ts"),
          range: { side: "new", start: 1, end: 1 },
          body: "nit"
        })
        const stateNow = state.views.pipe(
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
          Effect.map((view) => view.comments[0]?.state._tag)
        )
        yield* commit(repo, gitFails)
        const whileGitFails = yield* stateNow
        yield* commit(repo, gitWorks)
        return [whileGitFails, yield* stateNow]
      }).pipe(Effect.provide(live(repo)))

      assert.deepStrictEqual(states, ["Open", "Open"])
    }))
})

describe("ChangeState agent sessions", () => {
  it.effect("hands out again what a wait returned when the server restarts before the next wait (never lost)", () =>
    Effect.gen(function*() {
      const repo = yield* Ref.make(before)
      const store = yield* Layer.build(Store.layerMemory)
      const server = ChangeState.layer({ baseRef: "main" }).pipe(
        Layer.provide([Git.layerTest(repo), Layer.succeedContext(store), StackTool.layerTest({})])
      )
      const change = { branch: "feature", base: "main", head: before.head }
      const waitOnce = Effect.flatMap(ChangeState, (state) => state.wait({ change, timeout: 60_000 }))

      const first = yield* Effect.gen(function*() {
        const state = yield* ChangeState
        const view = yield* state.views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
        yield* state.openSession({ change, agent: "Claude Code" })
        yield* state.comment({
          change,
          id: CommentId.make("c1"),
          chunk: view.chunks[0]!.id,
          path: FilePath.make("a.ts"),
          range: { side: "new", start: 1, end: 1 },
          body: "Name it better"
        })
        yield* state.send({ change, id: SendId.make("s1"), summary: null })
        return yield* waitOnce
      }).pipe(Effect.provide(server))
      const afterRestart = yield* waitOnce.pipe(Effect.provide(server))

      assert.deepStrictEqual([first.map((event) => event.id), afterRestart.map((event) => event.id)], [["s1"], ["s1"]])
    }).pipe(Effect.scoped))
})
