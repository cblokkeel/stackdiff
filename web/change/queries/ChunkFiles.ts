import { Duration, Effect, Schema } from "effect"
import { Command, UiHttpApi } from "effect/ui"
import { Api, ChunkDiffQuery } from "../../../src/api/Api"
import { type ChunkId, type CommitSha, ContentHash } from "../../../src/domain/ids"
import { type DiffSettings, shownDiff } from "../../../src/domain/review"
import { type ChangeView, type ChunkSummary, threadGroups } from "../../../src/domain/view"
import { ApiClient } from "../services/ApiClient"

export class ChunkFiles extends UiHttpApi.QueryService<ChunkFiles>()("stackdiff/web/change/ChunkFiles", {
  api: Api,
  client: ApiClient,
  group: "change",
  endpoint: "chunk",
  staleTime: Duration.infinity
}) {}

export const ChunkFilesArgs = Schema.Struct({ params: Schema.Struct({ hash: ContentHash }), query: ChunkDiffQuery })
export type ChunkFilesArgs = typeof ChunkFilesArgs.Type

export const chunkFilesArgs = (diff: {
  readonly hash: ContentHash
  readonly head: CommitSha
  readonly since: CommitSha | null
  readonly whitespace: DiffSettings["whitespace"]
}): ChunkFilesArgs => ({
  params: { hash: diff.hash },
  query: diff.since === null
    ? { head: diff.head, whitespace: diff.whitespace }
    : { head: diff.head, whitespace: diff.whitespace, since: diff.since }
})

export const chunkPageFiles = (view: ChangeView, chunk: ChunkSummary) =>
  chunkFilesArgs({ hash: chunk.hash, head: view.head, ...shownDiff(chunk.review, view.settings, "interdiff") })

export const threadChunkFiles = (view: ChangeView, current: ChunkId | null) =>
  threadGroups(view).flatMap((group) =>
    group.chunk === null || group.chunk.id === current ? [] : [chunkPageFiles(view, group.chunk)]
  )

export const prefetchesAtOnce = 2

export class PrefetchChunkFiles extends Command.Service<PrefetchChunkFiles>()("stackdiff/web/change/PrefetchChunkFiles", {
  args: { chunks: Schema.Array(ChunkFilesArgs) }
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const files = yield* ChunkFiles
    return ({ chunks }) =>
      Effect.forEach(
        chunks,
        (args) => ChunkFiles.get(args).pipe(Effect.provideService(ChunkFiles, files), Effect.catchCause(() => Effect.void)),
        { concurrency: prefetchesAtOnce, discard: true }
      )
  }))
}
