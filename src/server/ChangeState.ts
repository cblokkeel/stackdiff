import { Clock, Context, Effect, Layer, Schedule, Semaphore, Stream, SubscriptionRef } from "effect"
import {
  ChangeMoved,
  type ChunkDiffQuery,
  ChunkNotFound,
  CommentNotFound,
  RangeNotInChunk,
  type WriteApproval,
  type WriteComment,
  type WriteReply,
  type WriteMark,
  type WriteSend,
  type WriteUnmark
} from "../api/Api"
import { type Comment, isOpen, linesIn, type Place, placeComment, placeOf, type Side } from "../domain/comments"
import { type FileDiff, lineCounts, pathsOf } from "../domain/diff"
import type { CommentId, CommitSha, ContentHash } from "../domain/ids"
import { type Change, type ChangeAt, changedSinceReview, type DiffSettings, sameChange } from "../domain/review"
import { perFileStack, type Stack, stackHash } from "../domain/stack"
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
  readonly content: ContentHash
}

interface State {
  readonly view: ChangeView
  readonly current: Snapshot
  readonly previous: Snapshot | null
}

const samePosition = (a: Position, b: Position) => a.head === b.head && a.base === b.base && a.branch === b.branch

const versionOf = (position: Position, side: Side) => side === "new" ? position.head : position.base

export class ChangeState extends Context.Service<ChangeState, {
  readonly views: Stream.Stream<ChangeView>
  readonly chunkFiles: (
    hash: ContentHash,
    query: ChunkDiffQuery
  ) => Effect.Effect<ReadonlyArray<FileDiff>, ChunkNotFound>
  readonly mark: (write: WriteMark) => Effect.Effect<void, ChangeMoved>
  readonly unmark: (write: WriteUnmark) => Effect.Effect<void, ChangeMoved>
  readonly comment: (write: WriteComment) => Effect.Effect<void, ChangeMoved | RangeNotInChunk>
  readonly reply: (comment: CommentId, write: WriteReply) => Effect.Effect<void, ChangeMoved | CommentNotFound>
  readonly resolve: (comment: CommentId, change: ChangeAt) => Effect.Effect<void, ChangeMoved | CommentNotFound>
  readonly unresolve: (comment: CommentId, change: ChangeAt) => Effect.Effect<void, ChangeMoved | CommentNotFound>
  readonly send: (write: WriteSend) => Effect.Effect<void, ChangeMoved>
  readonly approve: (write: WriteApproval) => Effect.Effect<void, ChangeMoved>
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
          const stack = perFileStack(diff)
          return { position, stack, content: stackHash(stack.chunks) }
        })

        const changeOf = (snapshot: Snapshot): Change => ({ branch: snapshot.position.branch, base: baseRef })

        const placeComments = Effect.fnUntraced(function*(snapshot: Snapshot, comments: ReadonlyArray<Comment>) {
          const { position, stack } = snapshot
          const targetOf = (comment: Comment) => versionOf(position, comment.range.side)
          const moveKey = (comment: Comment) => `${comment.commit}..${targetOf(comment)}`
          const moving = comments.filter((comment) => comment.commit !== targetOf(comment))
          const ranges = new Map(moving.map((comment) => [moveKey(comment), { from: comment.commit, to: targetOf(comment) }]))
          const moves = new Map(
            (yield* Effect.forEach(ranges, ([key, range]) =>
              git.diff({ ...range, whitespace: "show" }).pipe(
                Effect.map((diff) => [[key, diff] as const]),
                Effect.catch((error) =>
                  Effect.logWarning("stackdiff could not follow comments to the new commit", error).pipe(Effect.as([]))
                )
              ))).flat()
          )
          return new Map(comments.flatMap((comment): ReadonlyArray<readonly [CommentId, Place | null]> => {
            if (!moving.includes(comment)) return [[comment.id, placeComment(comment, undefined, stack.chunks)]]
            const diff = moves.get(moveKey(comment))
            return diff === undefined ? [] : [[comment.id, placeComment(comment, diff, stack.chunks)]]
          }))
        })

        const lastPlaces = (view: ChangeView | null) =>
          (view?.comments ?? []).map((comment) => [comment.id, placeOf(comment.state)] as const)

        const deriveView = Effect.fnUntraced(function*(snapshot: Snapshot, last: ChangeView | null) {
          const { position, stack } = snapshot
          const change = changeOf(snapshot)
          const facts = yield* store.facts(change)
          const interdiffs = new Map(
            yield* Effect.forEach(changedSinceReview(stack.chunks, facts.marks), ({ chunk, since }) =>
              git.diff({ from: since, to: position.head, whitespace: "show", paths: pathsOf(chunk.files) }).pipe(
                Effect.map((diff) => [chunk.id, lineCounts(diff.files)] as const),
                Effect.orElseSucceed(() => [chunk.id, null] as const)
              ))
          )
          const placed = yield* placeComments(snapshot, facts.comments)
          const goneNow = facts.comments
            .filter((comment) => placed.get(comment.id) === null && !facts.outdated.includes(comment.id))
            .map((comment) => comment.id)
          yield* store.outdate(goneNow, position.head)
          return changeView({
            branch: position.branch,
            base: { ref: baseRef, sha: position.base },
            head: position.head,
            stack,
            content: snapshot.content,
            facts: { ...facts, outdated: [...facts.outdated, ...goneNow] },
            interdiffs,
            places: new Map([...lastPlaces(last), ...placed]),
            settings: yield* store.diffSettings
          })
        })

        const first = yield* snapshotAt(yield* readPosition)
        const state = yield* SubscriptionRef.make<State>({
          view: yield* deriveView(first, null),
          current: first,
          previous: null
        })
        const oneAtATime = yield* Semaphore.make(1)

        const refresh = SubscriptionRef.get(state).pipe(
          Effect.flatMap((current) =>
            Effect.flatMap(deriveView(current.current, current.view), (view) => SubscriptionRef.set(state, { ...current, view }))
          ),
          oneAtATime.withPermit
        )

        const sync = Effect.gen(function*() {
          const position = yield* readPosition
          const current = yield* SubscriptionRef.get(state)
          if (samePosition(position, current.current.position)) return
          const next = yield* snapshotAt(position)
          yield* SubscriptionRef.set(state, { view: yield* deriveView(next, current.view), current: next, previous: current.current })
        }).pipe(
          oneAtATime.withPermit,
          Effect.catch((error) => Effect.logWarning("stackdiff sync failed, retrying", error))
        )

        yield* sync.pipe(Effect.repeat(Schedule.spaced("1 second")), Effect.forkScoped)

        const snapshots = (current: State) => [current.current, current.previous].filter((snapshot) => snapshot !== null)

        const findChunk = (current: State, hash: ContentHash, head: CommitSha) => {
          const snapshot = snapshots(current).find((candidate) => candidate.position.head === head)
          const chunk = snapshot?.stack.chunks.find((candidate) => candidate.hash === hash)
          return snapshot === undefined || chunk === undefined ? undefined : { snapshot, chunk }
        }

        const against = Effect.fnUntraced(function*(change: ChangeAt) {
          const current = yield* SubscriptionRef.get(state)
          const now = changeOf(current.current)
          if (!sameChange(change, now)) return yield* new ChangeMoved({ current: now })
          return current
        })

        const seenAt = Effect.fnUntraced(function*(change: ChangeAt) {
          const current = yield* against(change)
          const seen = snapshots(current).find((snapshot) => snapshot.position.head === change.head)
          if (seen === undefined) return yield* new ChangeMoved({ current: changeOf(current.current) })
          return { current, seen }
        })

        const onComment = Effect.fnUntraced(function*(comment: CommentId, change: ChangeAt) {
          const current = yield* against(change)
          if (!current.view.comments.some((candidate) => candidate.id === comment)) {
            return yield* new CommentNotFound({ comment })
          }
        })

        const now = Clock.currentTimeMillis

        return ChangeState.of({
          views: SubscriptionRef.changes(state).pipe(Stream.map((current) => current.view)),
          chunkFiles: Effect.fn("ChangeState.chunkFiles")(function*(hash, query) {
            const found = findChunk(yield* SubscriptionRef.get(state), hash, query.head)
            if (found === undefined) return yield* new ChunkNotFound({ hash, head: query.head })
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
          mark: ({ change, chunk, hash }) =>
            against(change).pipe(
              Effect.andThen(store.mark(change, { chunk, hash, head: change.head })),
              Effect.andThen(refresh)
            ),
          unmark: ({ change, chunk }) =>
            against(change).pipe(Effect.andThen(store.unmark(change, chunk)), Effect.andThen(refresh)),
          comment: Effect.fn("ChangeState.comment")(function*(write) {
            const { seen } = yield* seenAt(write.change)
            const anchor = { path: write.path, range: write.range }
            const chunk = seen.stack.chunks.find((candidate) => candidate.id === write.chunk)
            const lines = chunk === undefined ? null : linesIn(chunk.files, anchor)
            if (lines === null) return yield* new RangeNotInChunk({ chunk: write.chunk })
            yield* store.comment(write.change, {
              id: write.id,
              chunk: write.chunk,
              ...anchor,
              commit: versionOf(seen.position, write.range.side),
              lines,
              body: write.body,
              createdAt: yield* now
            })
            yield* refresh
          }),
          reply: Effect.fn("ChangeState.reply")(function*(comment, write) {
            yield* onComment(comment, write.change)
            yield* store.reply({ id: write.id, comment, body: write.body, createdAt: yield* now })
            yield* refresh
          }),
          resolve: (comment, change) =>
            onComment(comment, change).pipe(Effect.andThen(store.resolve(comment)), Effect.andThen(refresh)),
          unresolve: (comment, change) =>
            onComment(comment, change).pipe(Effect.andThen(store.unresolve(comment)), Effect.andThen(refresh)),
          send: Effect.fn("ChangeState.send")(function*(write) {
            const { current, seen } = yield* seenAt(write.change)
            const open = current.view.comments.filter((comment) => isOpen(comment.state)).map((comment) => comment.id)
            yield* store.send(write.change, {
              _tag: "Send",
              id: write.id,
              head: write.change.head,
              content: seen.content,
              summary: write.summary
            }, open)
            yield* refresh
          }),
          approve: Effect.fn("ChangeState.approve")(function*(write) {
            const { seen } = yield* seenAt(write.change)
            yield* store.approve(write.change, {
              _tag: "Approval",
              id: write.id,
              head: write.approved,
              content: seen.content,
              summary: write.summary
            })
            yield* refresh
          }),
          setDiffSettings: (settings) => store.setDiffSettings(settings).pipe(Effect.andThen(refresh))
        })
      })
    )
}
