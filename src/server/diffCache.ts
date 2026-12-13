import { Duration, Exit } from "effect"
import type { ChunkDiffQuery } from "../api/Api"
import type { CommitSha, ContentHash } from "../domain/ids"

export const diffCacheCapacity = 40

export interface ChunkFilesKey {
  readonly hash: ContentHash
  readonly head: CommitSha
  readonly base: CommitSha
  readonly whitespace: ChunkDiffQuery["whitespace"]
  readonly since: CommitSha | null
}

export const chunkFilesKey = (hash: ContentHash, base: CommitSha, query: ChunkDiffQuery): ChunkFilesKey => ({
  hash,
  head: query.head,
  base,
  whitespace: query.whitespace,
  since: query.since ?? null
})

export interface FixFilesKey {
  readonly since: CommitSha
  readonly commit: CommitSha
}

export const keepSuccesses = <A, E>(exit: Exit.Exit<A, E>) => Exit.isSuccess(exit) ? Duration.infinity : Duration.zero
