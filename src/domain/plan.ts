import { Schema, SchemaTransformation } from "effect"
import { lineMover, pathOnSide, type Side } from "./comments"
import type { Diff, FileDiff, Hunk, Line } from "./diff"
import { ChunkId, CommitSha, FilePath, PlanId } from "./ids"
import { type Chunk, chunkHash, type Stack } from "./stack"

const LineNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

const Span = Schema.Struct({ start: LineNumber, end: LineNumber }).check(
  Schema.makeFilter((span) => span.start <= span.end || "a range ends at or after its start")
)
export type Span = typeof Span.Type

export const LineSpan = Schema.String.check(
  Schema.isPattern(/^\d+(-\d+)?$/, { message: "write a line as \"12\" and a range as \"12-14\"" })
).pipe(
  Schema.decodeTo(
    Span,
    SchemaTransformation.transform({
      decode: (text) => {
        const [start, end = start] = text.split("-").map(Number)
        return { start: start ?? 0, end: end ?? 0 }
      },
      encode: (span) => span.start === span.end ? `${span.start}` : `${span.start}-${span.end}`
    })
  )
)

export const FileOwnership = Schema.Struct({
  path: FilePath,
  new: Schema.optional(Schema.Array(LineSpan)),
  old: Schema.optional(Schema.Array(LineSpan))
})
export type FileOwnership = typeof FileOwnership.Type

export const newChangesId = ChunkId.make("new-changes")

export const PlanChunkId = ChunkId.check(
  Schema.isPattern(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: "a chunk id is kebab-case, like \"write-batch\"" }),
  Schema.makeFilter((id) => id !== newChangesId || "\"new-changes\" is the chunk stackdiff makes for unplanned lines")
)

const Text = Schema.String.check(Schema.isMinLength(1))

export const PlanChunk = Schema.Struct({
  id: PlanChunkId,
  title: Text,
  summary: Text,
  dependsOn: Schema.optional(Schema.Array(ChunkId)),
  owns: Schema.NonEmptyArray(FileOwnership)
})
export type PlanChunk = typeof PlanChunk.Type

export const WiringNode = Schema.Struct({
  id: Text,
  kind: Schema.Literals(["chunk", "outside", "removed"]),
  chunk: Schema.optional(ChunkId),
  name: Text,
  file: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String)
})
export type WiringNode = typeof WiringNode.Type

export const WiringEdge = Schema.Struct({ from: Text, to: Text, label: Schema.optional(Schema.String) })
export type WiringEdge = typeof WiringEdge.Type

export const Wiring = Schema.Struct({ nodes: Schema.Array(WiringNode), edges: Schema.Array(WiringEdge) })
export type Wiring = typeof Wiring.Type

export const Handoff = Schema.Struct({
  symbol: Text,
  from: ChunkId,
  to: Schema.NonEmptyArray(ChunkId),
  note: Schema.String
})
export type Handoff = typeof Handoff.Type

export const Overview = Schema.Struct({
  headline: Text,
  paragraph: Schema.String,
  wiring: Wiring,
  handoffs: Schema.Array(Handoff)
})
export type Overview = typeof Overview.Type

export const Plan = Schema.Struct({
  agent: Schema.optional(Text),
  chunks: Schema.NonEmptyArray(PlanChunk),
  overview: Schema.optional(Overview)
})
export type Plan = typeof Plan.Type

export const PlanJson = Schema.fromJsonString(Plan)

export const PlanFact = Schema.Struct({ id: PlanId, head: CommitSha, base: CommitSha, plan: Plan })
export type PlanFact = typeof PlanFact.Type

export const agentOf = (plan: Plan) => plan.agent ?? "agent"

const Spans = Schema.Array(LineSpan)

const Lines = { new: Spans, old: Spans }

export const PlanProblem = Schema.Union([
  Schema.TaggedStruct("Unowned", { path: FilePath, hunk: Schema.NullOr(Schema.String), ...Lines }),
  Schema.TaggedStruct("OwnedTwice", {
    path: FilePath,
    hunk: Schema.NullOr(Schema.String),
    chunks: Schema.Array(ChunkId),
    ...Lines
  }),
  Schema.TaggedStruct("UnknownFile", { chunk: ChunkId, path: FilePath }),
  Schema.TaggedStruct("EmptyChunk", { chunk: ChunkId }),
  Schema.TaggedStruct("DuplicateChunk", { chunk: ChunkId }),
  Schema.TaggedStruct("UnknownDependency", { chunk: ChunkId, dependsOn: ChunkId }),
  Schema.TaggedStruct("LaterDependency", { chunk: ChunkId, dependsOn: ChunkId }),
  Schema.TaggedStruct("UnknownChunk", { chunk: ChunkId }),
  Schema.TaggedStruct("UnknownNode", { node: Schema.String }),
  Schema.TaggedStruct("DuplicateNode", { node: Schema.String })
])
export type PlanProblem = typeof PlanProblem.Type

interface Numbered {
  readonly line: Line
  readonly old: number
  readonly new: number
}

const numbered = (hunk: Hunk): ReadonlyArray<Numbered> => {
  let old = hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart
  let next = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart
  return hunk.lines.map((line) => {
    const at = { line, old, new: next }
    if (line.kind !== "add") old++
    if (line.kind !== "del") next++
    return at
  })
}

const sideOf = (line: Line): Side => line.kind === "del" ? "old" : "new"

const numberOn = (at: Numbered) => at.line.kind === "del" ? at.old : at.new

const covers = (ownership: FileOwnership, side: Side, line: number | null) => {
  if (ownership.new === undefined && ownership.old === undefined) return true
  if (line === null) return true
  return (ownership[side] ?? []).some((span) => span.start <= line && line <= span.end)
}

const ownersAtPlanHead = (plan: Plan) => {
  const byPath = new Map<FilePath, Array<{ readonly chunk: ChunkId; readonly ownership: FileOwnership }>>()
  for (const chunk of plan.chunks) {
    for (const ownership of chunk.owns) {
      byPath.set(ownership.path, [...(byPath.get(ownership.path) ?? []), { chunk: chunk.id, ownership }])
    }
  }
  return (path: FilePath, side: Side, line: number | null): ReadonlyArray<ChunkId> =>
    (byPath.get(path) ?? []).filter((entry) => covers(entry.ownership, side, line)).map((entry) => entry.chunk)
}

const toSpans = (numbers: ReadonlyArray<number>): ReadonlyArray<Span> =>
  numbers.toSorted((a, b) => a - b).reduce<Array<Span>>((spans, line) => {
    const last = spans.at(-1)
    if (last !== undefined && last.end + 1 === line) return [...spans.slice(0, -1), { ...last, end: line }]
    return [...spans, { start: line, end: line }]
  }, [])

const hunkHeader = (hunk: Hunk) =>
  `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`

const linesBySide = (lines: ReadonlyArray<Numbered>) => ({
  new: toSpans(lines.filter((at) => sideOf(at.line) === "new").map(numberOn)),
  old: toSpans(lines.filter((at) => sideOf(at.line) === "old").map(numberOn))
})

const ownershipProblems = (plan: Plan, diff: Diff): ReadonlyArray<PlanProblem> => {
  const ownersOf = ownersAtPlanHead(plan)
  const owned = new Set<ChunkId>()
  const problems: Array<PlanProblem> = []
  for (const file of diff.files) {
    if (file.hunks.length === 0) {
      const owners = ownersOf(file.path, "new", null)
      owners.forEach((chunk) => owned.add(chunk))
      if (owners.length === 0) problems.push({ _tag: "Unowned", path: file.path, hunk: null, new: [], old: [] })
      if (owners.length > 1) {
        problems.push({ _tag: "OwnedTwice", path: file.path, hunk: null, chunks: owners, new: [], old: [] })
      }
      continue
    }
    for (const hunk of file.hunks) {
      const changed = numbered(hunk).filter((at) => at.line.kind !== "context")
      const owners = changed.map((at) => ownersOf(file.path, sideOf(at.line), numberOn(at)))
      owners.flat().forEach((chunk) => owned.add(chunk))
      const unowned = changed.filter((_, index) => owners[index]?.length === 0)
      if (unowned.length > 0) {
        problems.push({ _tag: "Unowned", path: file.path, hunk: hunkHeader(hunk), ...linesBySide(unowned) })
      }
      const shared = new Map<string, { readonly chunks: ReadonlyArray<ChunkId>; readonly lines: Array<Numbered> }>()
      changed.forEach((at, index) => {
        const chunks = owners[index] ?? []
        if (chunks.length < 2) return
        const key = chunks.join(" ")
        shared.set(key, { chunks, lines: [...(shared.get(key)?.lines ?? []), at] })
      })
      for (const { chunks, lines } of shared.values()) {
        problems.push({ _tag: "OwnedTwice", path: file.path, hunk: hunkHeader(hunk), chunks, ...linesBySide(lines) })
      }
    }
  }
  const paths = new Set(diff.files.map((file) => file.path))
  for (const chunk of plan.chunks) {
    for (const { path } of chunk.owns) {
      if (!paths.has(path)) problems.push({ _tag: "UnknownFile", chunk: chunk.id, path })
    }
    if (!owned.has(chunk.id)) problems.push({ _tag: "EmptyChunk", chunk: chunk.id })
  }
  return problems
}

const repeated = <A>(values: ReadonlyArray<A>) => [...new Set(values.filter((value, index) => values.indexOf(value) !== index))]

const orderProblems = (plan: Plan): ReadonlyArray<PlanProblem> => {
  const ids = plan.chunks.map((chunk) => chunk.id)
  return [
    ...repeated(ids).map((chunk): PlanProblem => ({ _tag: "DuplicateChunk", chunk })),
    ...plan.chunks.flatMap((chunk, index) =>
      (chunk.dependsOn ?? []).flatMap((dependsOn): ReadonlyArray<PlanProblem> => {
        const at = ids.indexOf(dependsOn)
        if (at === -1) return [{ _tag: "UnknownDependency", chunk: chunk.id, dependsOn }]
        return at >= index ? [{ _tag: "LaterDependency", chunk: chunk.id, dependsOn }] : []
      })
    )
  ]
}

const overviewProblems = (plan: Plan): ReadonlyArray<PlanProblem> => {
  const { overview } = plan
  if (overview === undefined) return []
  const ids = new Set(plan.chunks.map((chunk) => chunk.id))
  const nodes = overview.wiring.nodes.map((node) => node.id)
  const named = [
    ...overview.wiring.nodes.flatMap((node) => node.chunk === undefined ? [] : [node.chunk]),
    ...overview.handoffs.flatMap((handoff) => [handoff.from, ...handoff.to])
  ]
  const ends = overview.wiring.edges.flatMap((edge) => [edge.from, edge.to])
  return [
    ...repeated(nodes).map((node): PlanProblem => ({ _tag: "DuplicateNode", node })),
    ...[...new Set(ends)].filter((node) => !nodes.includes(node)).map((node): PlanProblem => ({ _tag: "UnknownNode", node })),
    ...[...new Set(named)].filter((chunk) => !ids.has(chunk)).map((chunk): PlanProblem => ({ _tag: "UnknownChunk", chunk }))
  ]
}

export const checkPlan = (plan: Plan, diff: Diff): ReadonlyArray<PlanProblem> => [
  ...orderProblems(plan),
  ...ownershipProblems(plan, diff),
  ...overviewProblems(plan)
]

export interface Trace {
  readonly path: (path: FilePath) => FilePath | null
  readonly line: (file: FileDiff, side: Side, line: number) => number | null
}

export const atPlanHead: Trace = { path: (path) => path, line: (_file, _side, line) => line }

const fileFrom = (diff: Diff, path: FilePath | null) =>
  path === null ? undefined : diff.files.find((candidate) => pathOnSide(candidate, "old") === path)

const moverIn = (diff: Diff | null, path: FilePath | null) => {
  const file = diff === null ? undefined : fileFrom(diff, path)
  if (file === undefined) return (line: number): number | null => line
  if (file._tag === "Deleted") return () => null
  return lineMover(file.hunks)
}

export const traceBack = (sinceHead: Diff, sinceBase: Diff | null): Trace => ({
  path: (path) => {
    const file = fileFrom(sinceHead, path)
    if (file === undefined) return path
    return file._tag === "Deleted" ? null : file.path
  },
  line: (file, side, line) =>
    side === "new"
      ? moverIn(sinceHead, pathOnSide(file, "new"))(line)
      : moverIn(sinceBase, pathOnSide(file, "old"))(line)
})

type Owner = ChunkId | null

const nearestOwners = (owners: ReadonlyArray<Owner>): ReadonlyArray<ChunkId> => {
  const known = owners.flatMap((owner, index) => owner === null ? [] : [{ owner, index }])
  return owners.map((owner, index) =>
    owner ?? known.findLast((candidate) => candidate.index < index)?.owner ?? known.find((candidate) => candidate.index > index)?.owner ?? newChangesId
  )
}

interface Piece {
  readonly owner: ChunkId
  readonly lines: Array<Numbered>
}

const pieceHunk = (section: string, lines: ReadonlyArray<Numbered>): Hunk => {
  const oldLines = lines.filter((at) => at.line.kind !== "add").length
  const newLines = lines.filter((at) => at.line.kind !== "del").length
  const first = lines[0]!
  return {
    oldStart: oldLines === 0 ? first.old - 1 : first.old,
    oldLines,
    newStart: newLines === 0 ? first.new - 1 : first.new,
    newLines,
    section,
    lines: lines.map((at) => at.line)
  }
}

const splitHunk = (hunk: Hunk, ownerOfChange: (changed: number) => ChunkId) => {
  const lines = numbered(hunk)
  const pieces: Array<Piece> = []
  let leading: Array<Numbered> = []
  let changed = 0
  for (const at of lines) {
    const current = pieces.at(-1)
    if (at.line.kind === "context") {
      if (current === undefined) leading = [...leading, at]
      else current.lines.push(at)
      continue
    }
    const owner = ownerOfChange(changed++)
    if (current?.owner === owner) current.lines.push(at)
    else pieces.push({ owner, lines: current === undefined ? [...leading, at] : [at] })
  }
  if (pieces.length === 1) return [{ owner: pieces[0]!.owner, hunk }]
  return pieces.map((piece) => ({ owner: piece.owner, hunk: pieceHunk(hunk.section, piece.lines) }))
}

const newChanges = {
  title: "New changes",
  summary: "Lines from commits after the plan that fit no planned chunk.\nThe agent places them by sending a new plan."
}

export const planStack = (plan: Plan, diff: Diff, trace: Trace): Stack => {
  const ownersOf = ownersAtPlanHead(plan)
  const firstOwner = (owners: ReadonlyArray<ChunkId>): Owner => owners[0] ?? null
  const files = new Map<ChunkId, Array<FileDiff>>()
  const give = (owner: ChunkId, file: FileDiff) => files.set(owner, [...(files.get(owner) ?? []), file])
  for (const file of diff.files) {
    const planPath = trace.path(file.path)
    if (file.hunks.length === 0) {
      give(planPath === null ? newChangesId : firstOwner(ownersOf(planPath, "new", null)) ?? newChangesId, file)
      continue
    }
    const hunks = new Map<ChunkId, Array<Hunk>>()
    for (const hunk of file.hunks) {
      const changed = numbered(hunk).filter((at) => at.line.kind !== "context")
      const owners = nearestOwners(changed.map((at) => {
        const side = sideOf(at.line)
        const line = trace.line(file, side, numberOn(at))
        return planPath === null || line === null ? null : firstOwner(ownersOf(planPath, side, line))
      }))
      for (const piece of splitHunk(hunk, (index) => owners[index] ?? newChangesId)) {
        hunks.set(piece.owner, [...(hunks.get(piece.owner) ?? []), piece.hunk])
      }
    }
    for (const [owner, owned] of hunks) give(owner, { ...file, hunks: owned })
  }
  const planned = plan.chunks.map((chunk) => ({ ...chunk, dependsOn: chunk.dependsOn ?? [] }))
  return {
    chunks: [...planned, { id: newChangesId, ...newChanges, dependsOn: [] }].flatMap((chunk): ReadonlyArray<Chunk> => {
      const owned = files.get(chunk.id)
      if (owned === undefined) return []
      return [{
        id: chunk.id,
        hash: chunkHash(owned),
        title: chunk.title,
        summary: chunk.summary,
        dependsOn: chunk.dependsOn,
        files: owned
      }]
    })
  }
}

interface Placed {
  readonly owner: ChunkId
  readonly hunk: Hunk
}

const piecesOf = (stack: Stack, path: FilePath): ReadonlyArray<Placed> =>
  stack.chunks.flatMap((chunk) =>
    chunk.files.filter((file) => file.path === path).flatMap((file) => file.hunks.map((hunk) => ({ owner: chunk.id, hunk })))
  )

const ownerAtHead = (pieces: ReadonlyArray<Placed>) => (at: Numbered): Owner => {
  const deletedRightBefore = at.line.kind === "del"
    ? pieces.find(({ hunk }) => hunk.newLines === 0 && hunk.newStart + 1 === at.new)
    : undefined
  const covering = pieces.find(({ hunk }) => hunk.newStart <= at.new && at.new < hunk.newStart + hunk.newLines)
  return (deletedRightBefore ?? covering)?.owner ?? null
}

export const clipToChunk = (stack: Stack, chunk: Chunk, files: ReadonlyArray<FileDiff>): ReadonlyArray<FileDiff> =>
  files.flatMap((file) => {
    const pieces = piecesOf(stack, file.path)
    if (new Set(pieces.map((piece) => piece.owner)).size < 2) return [file]
    const ownerOf = ownerAtHead(pieces)
    const hunks = file.hunks.flatMap((hunk) => {
      const owners = nearestOwners(numbered(hunk).filter((at) => at.line.kind !== "context").map(ownerOf))
      return splitHunk(hunk, (index) => owners[index] ?? newChangesId)
        .filter((piece) => piece.owner === chunk.id)
        .map((piece) => piece.hunk)
    })
    return hunks.length === 0 ? [] : [{ ...file, hunks }]
  })
