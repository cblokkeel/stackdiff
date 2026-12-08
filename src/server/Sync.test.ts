import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Ref, Stream } from "effect"
import { TestClock } from "effect/testing"
import { Added, type FileDiff } from "../domain/diff"
import { CommitSha, FilePath } from "../domain/ids"
import { Git, type TestRepo } from "../services/git/Git"
import { ChangeState } from "./ChangeState"
import { SyncedChangeState } from "./Sync"

const addedFile = (path: string): FileDiff =>
  Added.make({
    path: FilePath.make(path),
    hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, section: "", lines: [{ kind: "add", text: path }] }]
  })

const before: TestRepo = {
  head: CommitSha.make("one"),
  mergeBase: CommitSha.make("base"),
  branch: "feature",
  diff: { files: [addedFile("a.ts")] }
}

const after: TestRepo = {
  ...before,
  head: CommitSha.make("two"),
  diff: { files: [addedFile("a.ts"), addedFile("b.ts")] }
}

describe("SyncedChangeState", () => {
  it.effect("publishes a new view when a new commit lands", () =>
    Effect.gen(function*() {
      const repo = yield* Ref.make(before)
      const commitThenTick = Ref.set(repo, after).pipe(Effect.andThen(TestClock.adjust("1 second")))

      const views = yield* Effect.gen(function*() {
        const state = yield* ChangeState
        return yield* state.views.pipe(
          Stream.tap((view) => view.head === before.head ? commitThenTick : Effect.void),
          Stream.take(2),
          Stream.runCollect
        )
      }).pipe(Effect.provide(SyncedChangeState({ baseRef: "main" }).pipe(Layer.provide(Git.layerTest(repo)))))

      assert.deepStrictEqual(views.map((view) => [view.base.ref, view.head, view.chunks.length]), [
        ["main", "one", 1],
        ["main", "two", 2]
      ])
    }))
})
