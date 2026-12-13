import type { ExpandedHunksMap, FileDiffMetadata, HunkExpansionRegion } from "@pierre/diffs"
import type { Side } from "../../../src/domain/comments"
import { lastAbove, lastIn } from "./patch"

export interface FileLine {
  readonly side: Side
  readonly line: number
}

interface Gap {
  readonly index: number
  readonly size: number
  readonly last: Record<Side, number>
}

const gapsOf = (diff: FileDiffMetadata): ReadonlyArray<Gap> => {
  const between = diff.hunks.map((hunk, index) => ({
    index,
    size: hunk.collapsedBefore,
    last: { new: lastAbove(hunk.additionStart, hunk.additionCount), old: lastAbove(hunk.deletionStart, hunk.deletionCount) }
  }))
  const final = diff.hunks.at(-1)
  if (final === undefined) return between
  const end = { new: lastIn(final.additionStart, final.additionCount), old: lastIn(final.deletionStart, final.deletionCount) }
  const size = Math.max(diff.additionLines.length - end.new, 0)
  return [...between, { index: diff.hunks.length, size, last: { new: end.new + size, old: end.old + size } }]
}

const firstOf = (gap: Gap, side: Side) => gap.last[side] - gap.size + 1

export const linesFrom = (from: number, count: number) => Array.from({ length: Math.max(count, 0) }, (_, offset) => from + offset)

export const revealedLines = (diff: FileDiffMetadata, expanded: ExpandedHunksMap): ReadonlyArray<FileLine> =>
  gapsOf(diff).flatMap((gap) => {
    const region = expanded.get(gap.index)
    if (region === undefined) return []
    const top = Math.min(region.fromStart, gap.size)
    const bottom = Math.min(region.fromEnd, gap.size - top)
    return [...linesFrom(firstOf(gap, "new"), top), ...linesFrom(gap.last.new - bottom + 1, bottom)].map((line) => ({ side: "new", line }))
  })

const regionFor = (size: number, rows: ReadonlySet<number>): HunkExpansionRegion => {
  let fromStart = 0
  while (rows.has(fromStart + 1)) fromStart++
  let fromEnd = 0
  while (rows.has(size - fromEnd)) fromEnd++
  for (const row of rows) {
    const hiddenAbove = row - fromStart
    const hiddenBelow = size - fromEnd - row + 1
    if (hiddenAbove <= 0 || hiddenBelow <= 0) continue
    if (hiddenAbove <= hiddenBelow) fromStart = row
    else fromEnd = size - row + 1
  }
  return { fromStart, fromEnd }
}

export const expansionFor = (diff: FileDiffMetadata, lines: ReadonlyArray<FileLine>): ExpandedHunksMap =>
  new Map(gapsOf(diff).flatMap((gap) => {
    const rows = new Set(
      lines.map(({ side, line }) => line - firstOf(gap, side) + 1).filter((row) => row >= 1 && row <= gap.size)
    )
    if (rows.size === 0) return []
    const afterLastHunk = gap.index === diff.hunks.length
    return [[gap.index, afterLastHunk ? { fromStart: Math.max(...rows), fromEnd: 0 } : regionFor(gap.size, rows)] as const]
  }))

export const sameExpansion = (a: ExpandedHunksMap, b: ExpandedHunksMap) =>
  a.size === b.size &&
  [...a].every(([gap, region]) => b.get(gap)?.fromStart === region.fromStart && b.get(gap)?.fromEnd === region.fromEnd)
