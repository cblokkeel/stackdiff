import { Schema } from "effect"
import { FilePath } from "./ids"

export const Line = Schema.Struct({
  kind: Schema.Literals(["context", "add", "del"]),
  text: Schema.String
})
export type Line = typeof Line.Type

export const Hunk = Schema.Struct({
  oldStart: Schema.Int,
  oldLines: Schema.Int,
  newStart: Schema.Int,
  newLines: Schema.Int,
  section: Schema.String,
  lines: Schema.Array(Line)
})
export type Hunk = typeof Hunk.Type

export const Added = Schema.TaggedStruct("Added", { path: FilePath, hunks: Schema.Array(Hunk) })
export const Deleted = Schema.TaggedStruct("Deleted", { path: FilePath, hunks: Schema.Array(Hunk) })
export const Modified = Schema.TaggedStruct("Modified", { path: FilePath, hunks: Schema.Array(Hunk) })
export const Renamed = Schema.TaggedStruct("Renamed", {
  from: FilePath,
  path: FilePath,
  similarity: Schema.Int,
  hunks: Schema.Array(Hunk)
})

export const FileDiff = Schema.Union([Added, Deleted, Modified, Renamed])
export type FileDiff = typeof FileDiff.Type

export const ChunkFile = Schema.Struct({ file: FileDiff, oldText: Schema.String, newText: Schema.String })
export type ChunkFile = typeof ChunkFile.Type

export const textLines = (text: string): ReadonlyArray<string> =>
  text === "" ? [] : (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n")

export const Diff = Schema.Struct({ files: Schema.Array(FileDiff) })
export type Diff = typeof Diff.Type

export const lineCounts = (files: ReadonlyArray<FileDiff>) => {
  const lines = files.flatMap((file) => file.hunks.flatMap((hunk) => hunk.lines))
  return {
    adds: lines.filter((line) => line.kind === "add").length,
    dels: lines.filter((line) => line.kind === "del").length
  }
}

export const pathsOf = (files: ReadonlyArray<FileDiff>) =>
  files.flatMap((file) => file._tag === "Renamed" ? [file.from, file.path] : [file.path])
