import { Context, Effect, Layer, Schedule, Semaphore, Stream, SubscriptionRef } from "effect"
import { type ChunkDiffQuery, ChunkNotFound } from "../api/Api"
import { type FileDiff, lineCounts, pathsOf } from "../domain/diff"
import type { ChunkId, CommitSha, ContentHash } from "../domain/ids"
import { type Change, changedSinceReview, type DiffSettings, type Mark } from "../domain/review"
import { perFileStack, type Stack } from "../domain/stack"
import { changeView, type ChangeView } from "../domain/view"
import { Git } from "../services/git/Git"
import { Store } from "../services/store/Store"

interface Position {
  readonly head: CommitSha
  readonly base: CommitSha
  readonly branch: string | null
}

interface Snapshot {
  readonly position: Position
  readonly stack: Stack
}

interface State {
  readonly view: ChangeView
  readonly current: Snapshot
  readonly previous: Snapshot | null
}

const samePosition = (a: Position, b: Position) => a.head === b.head && a.base === b.base && a.branch === b.branch

export class ChangeState extends Context.Service<ChangeState, {
  readonly views: Stream.Stream<ChangeView>
  readonly chunkFiles: (
    hash: ContentHash,
    query: ChunkDiffQuery
  ) => Effect.Effect<ReadonlyArray<FileDiff>, ChunkNotFound>
  readonly mark: (mark: Mark) => Effect.Effect<void>
  readonly unmark: (chunk: ChunkId) => Effect.Effect<void>
  readonly setDiffSettings: (settings: DiffSettings) => Effect.Effect<void>
}>()("stackdiff/server/ChangeState") {
  static readonly layer = (options: { readonly baseRef: string }) =>
    Layer.effect(
      ChangeState,
      Effect.gen(function*() {
        const git = yield* Git
        const store = yield* Store
        const { baseRef } = options

        const readPosition = Effect.all({
          head: git.head,
          base: git.mergeBase(baseRef),
          branch: git.branch
        })

        const snapshotAt = Effect.fnUntraced(function*(position: Position) {
          const diff = yield* git.diff({ from: position.base, to: position.head, whitespace: "show" })
          return { position, stack: perFileStack(diff) }
        })

        const changeOf = (snapshot: Snapshot): Change => ({ branch: snapshot.position.branch, base: baseRef })

        const deriveView = Effect.fnUntraced(function*(snapshot: Snapshot) {
          const { position, stack } = snapshot
          const marks = yield* store.marks(changeOf(snapshot))
          const interdiffs = new Map(
            yield* Effect.forEach(changedSinceReview(stack.chunks, marks), ({ chunk, since }) =>
              git.diff({ from: since, to: position.head, whitespace: "show", paths: pathsOf(chunk.files) }).pipe(
                Effect.map((diff) => [chunk.id, lineCounts(diff.files)] as const),
                Effect.orElseSucceed(() => [chunk.id, null] as const)
              ))
          )
          return changeView({
            branch: position.branch,
            base: { ref: baseRef, sha: position.base },
            head: position.head,
            stack,
            facts: { marks, comments: [], replies: [], resolved: [], outdated: [], sent: [], events: [] },
            interdiffs,
            places: new Map(),
            settings: yield* store.diffSettings
          })
        })

        const first = yield* snapshotAt(yield* readPosition)
        const state = yield* SubscriptionRef.make<State>({
          view: yield* deriveView(first),
          current: first,
          previous: null
        })
        const oneAtATime = yield* Semaphore.make(1)

        const refresh = SubscriptionRef.get(state).pipe(
          Effect.flatMap((current) =>
            Effect.flatMap(deriveView(current.current), (view) => SubscriptionRef.set(state, { ...current, view }))
          ),
          oneAtATime.withPermit
        )

        const sync = Effect.gen(function*() {
          const position = yield* readPosition
          const current = yield* SubscriptionRef.get(state)
          if (samePosition(position, current.current.position)) return
          const next = yield* snapshotAt(position)
          yield* SubscriptionRef.set(state, { view: yield* deriveView(next), current: next, previous: current.current })
        }).pipe(
          oneAtATime.withPermit,
          Effect.catch((error) => Effect.logWarning("stackdiff sync failed, retrying", error))
        )

        yield* sync.pipe(Effect.repeat(Schedule.spaced("1 second")), Effect.forkScoped)

        const findChunk = (current: State, hash: ContentHash) => {
          for (const snapshot of [current.current, current.previous]) {
            const chunk = snapshot?.stack.chunks.find((candidate) => candidate.hash === hash)
            if (snapshot !== null && chunk !== undefined) return { snapshot, chunk }
          }
          return undefined
        }

        const recordFact = (write: (change: Change) => Effect.Effect<void>) =>
          SubscriptionRef.get(state).pipe(
            Effect.flatMap((current) => write(changeOf(current.current))),
            Effect.andThen(refresh)
          )

        return ChangeState.of({
          views: SubscriptionRef.changes(state).pipe(Stream.map((current) => current.view)),
          chunkFiles: Effect.fn("ChangeState.chunkFiles")(function*(hash, query) {
            const found = findChunk(yield* SubscriptionRef.get(state), hash)
            if (found === undefined) return yield* new ChunkNotFound({ hash })
            const { snapshot, chunk } = found
            if (query.whitespace === "show" && query.since === undefined) return chunk.files
            const diff = yield* git.diff({
              from: query.since ?? snapshot.position.base,
              to: snapshot.position.head,
              whitespace: query.whitespace,
              paths: pathsOf(chunk.files)
            }).pipe(Effect.orDie)
            return diff.files
          }),
          mark: (mark) => recordFact((change) => store.mark(change, mark)),
          unmark: (chunk) => recordFact((change) => store.unmark(change, chunk)),
          setDiffSettings: (settings) => store.setDiffSettings(settings).pipe(Effect.andThen(refresh))
        })
      })
    )
}
