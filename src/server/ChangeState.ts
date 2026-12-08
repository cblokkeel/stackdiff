import { Context, type Effect, type Stream } from "effect"
import type { ChunkDiffQuery, ChunkNotFound } from "../api/Api"
import type { FileDiff } from "../domain/diff"
import type { ChunkId, ContentHash } from "../domain/ids"
import type { DiffSettings, Mark } from "../domain/review"
import type { ChangeView } from "../domain/view"

export class ChangeState extends Context.Service<ChangeState, {
  readonly views: Stream.Stream<ChangeView>
  readonly chunkFiles: (
    hash: ContentHash,
    query: ChunkDiffQuery
  ) => Effect.Effect<ReadonlyArray<FileDiff>, ChunkNotFound>
  readonly mark: (mark: Mark) => Effect.Effect<void>
  readonly unmark: (chunk: ChunkId) => Effect.Effect<void>
  readonly setDiffSettings: (settings: DiffSettings) => Effect.Effect<void>
}>()("stackdiff/server/ChangeState") {}
