import { Schema } from "effect"
import { type Diff, FileDiff } from "./diff"
import { ChunkId } from "./ids"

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
