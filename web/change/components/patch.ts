import { processFile } from "@pierre/diffs"
import type { ChunkFile, FileDiff, Hunk, Line } from "../../../src/domain/diff"

const oldPath = (file: FileDiff) => file._tag === "Renamed" ? file.from : file.path

const gitHeader = (file: FileDiff): ReadonlyArray<string> => {
  const diffLine = `diff --git a/${oldPath(file)} b/${file.path}`
  switch (file._tag) {
    case "Added":
      return [diffLine, "new file mode 100644"]
    case "Deleted":
      return [diffLine, "deleted file mode 100644"]
    case "Modified":
      return [diffLine]
    case "Renamed":
      return [diffLine, `similarity index ${file.similarity}%`, `rename from ${file.from}`, `rename to ${file.path}`]
  }
}

const fileNames = (file: FileDiff) => [
  `--- ${file._tag === "Added" ? "/dev/null" : `a/${oldPath(file)}`}`,
  `+++ ${file._tag === "Deleted" ? "/dev/null" : `b/${file.path}`}`
]

const markers = { context: " ", add: "+", del: "-" } as const

const lineText = (line: Line) => `${markers[line.kind]}${line.text}`

const hunkText = (hunk: Hunk) => [
  `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@${hunk.section === "" ? "" : ` ${hunk.section}`}`,
  ...hunk.lines.map(lineText)
]

export const toPatch = (file: FileDiff): string => {
  const body = file.hunks.length === 0 ? [] : [...fileNames(file), ...file.hunks.flatMap(hunkText)]
  return `${[...gitHeader(file), ...body].join("\n")}\n`
}

export const toPierreDiff = ({ file, oldText, newText }: ChunkFile) => {
  const diff = processFile(toPatch(file), {
    oldFile: { name: oldPath(file), contents: oldText },
    newFile: { name: file.path, contents: newText }
  })
  if (diff === undefined) throw new Error(`The patch for ${file.path} has no file in it`)
  return diff
}
