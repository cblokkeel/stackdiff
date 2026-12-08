import { Schema } from "effect"
import { type Diff, FileDiff } from "./diff"
import { hashText } from "./hash"
import { ChunkId, ContentHash } from "./ids"
import { type Plan, plannedChunks, type Trace } from "./plan"

export const Chunk = Schema.Struct({
  id: ChunkId,
  hash: ContentHash,
  title: Schema.String,
  summary: Schema.NullOr(Schema.String),
  dependsOn: Schema.Array(ChunkId),
  files: Schema.Array(FileDiff)
})
export type Chunk = typeof Chunk.Type

export const Stack = Schema.Struct({ chunks: Schema.Array(Chunk) })
export type Stack = typeof Stack.Type

const byPath = (a: FileDiff, b: FileDiff) => a.path.localeCompare(b.path)

export const perFileStack = (diff: Diff): Stack => ({
  chunks: diff.files.toSorted(byPath).map((file) => ({
    id: ChunkId.make(`file:${file.path}`),
    hash: chunkHash([file]),
    title: file.path,
    summary: null,
    dependsOn: [],
    files: [file]
  }))
})

const contentOf = (file: FileDiff) => ({
  tag: file._tag,
  path: file.path,
  from: file._tag === "Renamed" ? file.from : null,
  hunks: file.hunks.map((hunk) => hunk.lines.map((line) => [line.kind, line.text]))
})

export const chunkHash = (files: ReadonlyArray<FileDiff>): ContentHash =>
  ContentHash.make(hashText(JSON.stringify(files.map(contentOf))))

export const stackHash = (chunks: ReadonlyArray<Chunk>): ContentHash =>
  ContentHash.make(hashText(chunks.map((chunk) => chunk.hash).toSorted().join("\n")))

export const planStack = (plan: Plan, diff: Diff, trace: Trace): Stack => ({
  chunks: plannedChunks(plan, diff, trace).map((chunk) => ({ ...chunk, hash: chunkHash(chunk.files) }))
})
