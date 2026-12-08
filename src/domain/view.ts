import { Schema } from "effect"
import { type FileDiff, lineCounts } from "./diff"
import { ChunkId, CommitSha, ContentHash, FilePath } from "./ids"
import { type Chunk, chunkHash, type Stack } from "./stack"

const Counts = { adds: Schema.Int, dels: Schema.Int }

export const FileSummary = Schema.Union([
  Schema.Struct({ _tag: Schema.Literals(["Added", "Deleted", "Modified"]), path: FilePath, ...Counts }),
  Schema.TaggedStruct("Renamed", { from: FilePath, path: FilePath, ...Counts })
])
export type FileSummary = typeof FileSummary.Type

export const ChunkSummary = Schema.Struct({
  id: ChunkId,
  hash: ContentHash,
  num: Schema.Int,
  title: Schema.String,
  files: Schema.Array(FileSummary),
  ...Counts
})
export type ChunkSummary = typeof ChunkSummary.Type

export const ChangeView = Schema.Struct({
  branch: Schema.NullOr(Schema.String),
  base: Schema.Struct({ ref: Schema.String, sha: CommitSha }),
  head: CommitSha,
  chunks: Schema.Array(ChunkSummary),
  totals: Schema.Struct({ files: Schema.Int, ...Counts })
})
export type ChangeView = typeof ChangeView.Type

const fileSummary = (file: FileDiff): FileSummary => {
  const counts = lineCounts([file])
  return file._tag === "Renamed"
    ? { _tag: "Renamed", from: file.from, path: file.path, ...counts }
    : { _tag: file._tag, path: file.path, ...counts }
}

const chunkSummary = (chunk: Chunk, index: number): ChunkSummary => ({
  id: chunk.id,
  hash: chunkHash(chunk),
  num: index + 1,
  title: chunk.title,
  files: chunk.files.map(fileSummary),
  ...lineCounts(chunk.files)
})

export const changeView = (input: {
  readonly branch: string | null
  readonly base: { readonly ref: string; readonly sha: CommitSha }
  readonly head: CommitSha
  readonly stack: Stack
}): ChangeView => {
  const files = input.stack.chunks.flatMap((chunk) => chunk.files)
  return {
    branch: input.branch,
    base: input.base,
    head: input.head,
    chunks: input.stack.chunks.map(chunkSummary),
    totals: { files: files.length, ...lineCounts(files) }
  }
}
