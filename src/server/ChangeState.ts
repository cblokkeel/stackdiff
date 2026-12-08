import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect"
import { ChunkNotFound } from "../api/Api"
import type { FileDiff } from "../domain/diff"
import type { ContentHash } from "../domain/ids"
import { chunkHash, type Stack } from "../domain/stack"
import type { ChangeView } from "../domain/view"

interface Snapshot {
  readonly view: ChangeView
  readonly stack: Stack
}

type FilesByHash = ReadonlyMap<ContentHash, ReadonlyArray<FileDiff>>

interface State {
  readonly view: ChangeView
  readonly files: FilesByHash
  readonly previousFiles: FilesByHash
}

const filesByHash = (stack: Stack): FilesByHash =>
  new Map(stack.chunks.map((chunk) => [chunkHash(chunk), chunk.files]))

export class ChangeState extends Context.Service<ChangeState, {
  readonly views: Stream.Stream<ChangeView>
  readonly chunkFiles: (hash: ContentHash) => Effect.Effect<ReadonlyArray<FileDiff>, ChunkNotFound>
  readonly publish: (snapshot: Snapshot) => Effect.Effect<void>
}>()("stackdiff/server/ChangeState") {
  static readonly make = Effect.fnUntraced(function*(initial: Snapshot) {
    const state = yield* SubscriptionRef.make<State>({
      view: initial.view,
      files: filesByHash(initial.stack),
      previousFiles: new Map()
    })

    return ChangeState.of({
      views: SubscriptionRef.changes(state).pipe(Stream.map((current) => current.view)),
      chunkFiles: Effect.fn("ChangeState.chunkFiles")(function*(hash) {
        const current = yield* SubscriptionRef.get(state)
        const files = current.files.get(hash) ?? current.previousFiles.get(hash)
        if (files === undefined) return yield* new ChunkNotFound({ hash })
        return files
      }),
      publish: (snapshot) =>
        SubscriptionRef.update(state, (current) => ({
          view: snapshot.view,
          files: filesByHash(snapshot.stack),
          previousFiles: current.files
        }))
    })
  })

  static readonly layerTest = (initial: Snapshot) => Layer.effect(ChangeState, ChangeState.make(initial))
}
