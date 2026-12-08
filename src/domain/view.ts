import { Schema } from "effect"
import { type FileDiff, lineCounts } from "./diff"
import { ChunkId, CommitSha, ContentHash, FilePath } from "./ids"
import { ChunkReview, chunkReview, Counts, DiffSettings, type Mark, progress } from "./review"
import type { Stack } from "./stack"

const CountFields = Counts.fields

export const FileSummary = Schema.Union([
  Schema.Struct({ _tag: Schema.Literals(["Added", "Deleted", "Modified"]), path: FilePath, ...CountFields }),
  Schema.TaggedStruct("Renamed", { from: FilePath, path: FilePath, ...CountFields })
])
export type FileSummary = typeof FileSummary.Type

export const ChunkSummary = Schema.Struct({
  id: ChunkId,
  hash: ContentHash,
  num: Schema.Int,
  title: Schema.String,
  files: Schema.Array(FileSummary),
  review: ChunkReview,
  ...CountFields
})
export type ChunkSummary = typeof ChunkSummary.Type

export const ChangeView = Schema.Struct({
  branch: Schema.NullOr(Schema.String),
  base: Schema.Struct({ ref: Schema.String, sha: CommitSha }),
  head: CommitSha,
  chunks: Schema.Array(ChunkSummary),
  totals: Schema.Struct({ files: Schema.Int, ...CountFields }),
  progress: Schema.Struct({ reviewed: Schema.Int, total: Schema.Int }),
  settings: DiffSettings
})
export type ChangeView = typeof ChangeView.Type

const fileSummary = (file: FileDiff): FileSummary => {
  const counts = lineCounts([file])
  return file._tag === "Renamed"
    ? { _tag: "Renamed", from: file.from, path: file.path, ...counts }
    : { _tag: file._tag, path: file.path, ...counts }
}

export const changeView = (input: {
  readonly branch: string | null
  readonly base: { readonly ref: string; readonly sha: CommitSha }
  readonly head: CommitSha
  readonly stack: Stack
  readonly marks: ReadonlyArray<Mark>
  readonly interdiffs: ReadonlyMap<ChunkId, Counts | null>
  readonly settings: DiffSettings
}): ChangeView => {
  const files = input.stack.chunks.flatMap((chunk) => chunk.files)
  const chunks = input.stack.chunks.map((chunk, index): ChunkSummary => ({
    id: chunk.id,
    hash: chunk.hash,
    num: index + 1,
    title: chunk.title,
    files: chunk.files.map(fileSummary),
    review: chunkReview(chunk, input.marks, input.interdiffs),
    ...lineCounts(chunk.files)
  }))
  return {
    branch: input.branch,
    base: input.base,
    head: input.head,
    chunks,
    totals: { files: files.length, ...lineCounts(files) },
    progress: progress(chunks),
    settings: input.settings
  }
}

export const neighbour = <C extends { readonly id: ChunkId }>(
  chunks: ReadonlyArray<C>,
  current: ChunkId | null,
  step: 1 | -1
): C | undefined => {
  const index = chunks.findIndex((chunk) => chunk.id === current)
  const target = index === -1 ? chunks[0] : chunks[Math.min(Math.max(index + step, 0), chunks.length - 1)]
  return target?.id === current ? undefined : target
}
