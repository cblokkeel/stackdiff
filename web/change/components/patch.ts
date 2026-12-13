import { processFile } from "@pierre/diffs"
import { type ChunkFile, type FileDiff, type Hunk, type Line, textLines } from "../../../src/domain/diff"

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

export const lastAbove = (start: number, count: number) => count === 0 ? start : start - 1

export const lastIn = (start: number, count: number) => count === 0 ? start : start + count - 1

export interface AlignedFile {
  readonly chunkFile: ChunkFile
  readonly filled: boolean
  readonly baseLineOf: ReadonlyMap<number, number>
  readonly pierreLineOf: ReadonlyMap<number, number>
}

export const alignOld = (chunkFile: ChunkFile): AlignedFile => {
  const { file, oldText, newText } = chunkFile
  const base = textLines(oldText)
  const head = textLines(newText)
  const lines: Array<string> = []
  const baseLineOf = new Map<number, number>()
  let filled = false
  let oldEnd = 0
  let newEnd = 0
  const keep = (to: number) => {
    for (let line = oldEnd + 1; line <= to; line++) {
      lines.push(base[line - 1] ?? "")
      baseLineOf.set(lines.length, line)
    }
  }
  const gapUntil = (oldTo: number, newTo: number) => {
    if (oldTo - oldEnd === newTo - newEnd) return keep(oldTo)
    filled = true
    for (let line = newEnd + 1; line <= newTo; line++) lines.push(head[line - 1] ?? "")
  }
  const hunks = file.hunks.map((hunk) => {
    gapUntil(lastAbove(hunk.oldStart, hunk.oldLines), lastAbove(hunk.newStart, hunk.newLines))
    const oldStart = hunk.oldLines === 0 ? lines.length : lines.length + 1
    oldEnd = lastAbove(hunk.oldStart, hunk.oldLines)
    keep(lastIn(hunk.oldStart, hunk.oldLines))
    oldEnd = lastIn(hunk.oldStart, hunk.oldLines)
    newEnd = lastIn(hunk.newStart, hunk.newLines)
    return { ...hunk, oldStart }
  })
  gapUntil(base.length, head.length)
  return {
    chunkFile: filled ? { file: { ...file, hunks }, oldText: `${lines.join("\n")}\n`, newText } : chunkFile,
    filled,
    baseLineOf,
    pierreLineOf: new Map([...baseLineOf].map(([line, at]) => [at, line]))
  }
}
