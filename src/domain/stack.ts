import { Schema } from "effect"
import { type Diff, FileDiff } from "./diff"
import { hashText } from "./hash"
import { ChunkId, ContentHash } from "./ids"

export const Chunk = Schema.Struct({
  id: ChunkId,
  title: Schema.String,
  files: Schema.Array(FileDiff)
})
export type Chunk = typeof Chunk.Type

export const Stack = Schema.Struct({
  source: Schema.Literals(["perFile"]),
  chunks: Schema.Array(Chunk)
})
export type Stack = typeof Stack.Type

const byPath = (a: FileDiff, b: FileDiff) => a.path.localeCompare(b.path)

export const perFileStack = (diff: Diff): Stack => ({
  source: "perFile",
  chunks: diff.files.toSorted(byPath).map((file) => ({
    id: ChunkId.make(`file:${file.path}`),
    title: file.path,
    files: [file]
  }))
})

const contentOf = (file: FileDiff) => ({
  tag: file._tag,
  path: file.path,
  from: file._tag === "Renamed" ? file.from : null,
  hunks: file.hunks.map((hunk) => hunk.lines.map((line) => [line.kind, line.text]))
})

export const chunkHash = (chunk: Chunk): ContentHash =>
  ContentHash.make(hashText(JSON.stringify(chunk.files.map(contentOf))))
