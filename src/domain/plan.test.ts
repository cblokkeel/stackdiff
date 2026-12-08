import { assert, describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { Added, Deleted, type Diff, type FileDiff, type Hunk, Modified, Renamed } from "./diff"
import { ChunkId, FilePath } from "./ids"
import { atPlanHead, checkPlan, clipToChunk, newChangesId, Plan, type PlanProblem, type Span, traceBack } from "./plan"
import { planStack } from "./stack"

const path = FilePath.make
const writer = path("src/writer.ts")
const batch = path("src/batch.ts")
const clock = path("src/shared/clock.ts")
const metrics = path("src/metrics.ts")

const hunk = (oldStart: number, newStart: number, lines: Hunk["lines"]): Hunk => ({
  oldStart,
  oldLines: lines.filter((line) => line.kind !== "add").length,
  newStart,
  newLines: lines.filter((line) => line.kind !== "del").length,
  section: "",
  lines
})

const del = (text: string) => ({ kind: "del", text }) as const
const add = (text: string) => ({ kind: "add", text }) as const
const context = (text: string) => ({ kind: "context", text }) as const

const imports = (at: number, extra: ReadonlyArray<Hunk["lines"][number]> = []) =>
  Modified.make({
    path: writer,
    hunks: [hunk(at, at, [del("import flush"), add("import batch"), ...extra, add("import retry"), context("shared")])]
  })

const batchFile = Added.make({ path: batch, hunks: [hunk(0, 1, [add("type Batch"), add("enqueue")])] })
const clockMove = Renamed.make({ from: path("src/util/clock.ts"), path: clock, similarity: 100, hunks: [] })

const atPlan: Diff = { files: [imports(1), batchFile, clockMove] }

const planJson = {
  agent: "Claude Code",
  chunks: [
    {
      id: "batch",
      title: "Queue frames in a batch",
      summary: "Adds the batch.\nNothing uses it yet.",
      owns: [{ path: batch }, { path: writer, new: ["1"], old: ["1"] }]
    },
    {
      id: "retry",
      title: "Retry a failed commit",
      summary: "Retries.\nRelies on batch.",
      dependsOn: ["batch"],
      owns: [{ path: writer, new: ["2"] }, { path: clock }]
    }
  ],
  overview: {
    headline: "How a write is committed",
    paragraph: "Frames queue, then commit.",
    wiring: {
      nodes: [
        { id: "write", kind: "chunk", chunk: "batch", name: "write()" },
        { id: "store", kind: "outside", name: "store" }
      ],
      edges: [{ from: "write", to: "store", label: "batch" }]
    },
    handoffs: [{ symbol: "Batch", from: "batch", to: ["retry"], note: "Passed on." }]
  }
}

type PlanJson = typeof planJson
const decode = (json: unknown) => Schema.decodeUnknownSync(Plan)(json)
const plan = decode(planJson)

const withChunks = (change: (chunks: PlanJson["chunks"]) => ReadonlyArray<unknown>) =>
  decode({ ...planJson, chunks: change(planJson.chunks) })
const batchChunk = planJson.chunks[0]!
const retryChunk = planJson.chunks[1]!

const id = ChunkId.make
const spans = (...pairs: ReadonlyArray<readonly [number, number]>) => pairs.map(([start, end]) => ({ start, end }))

describe("Plan", () => {
  it("reads lines as \"12\" and ranges as \"12-14\", and refuses anything else, or an empty list", () => {
    const owning = (lines: ReadonlyArray<string>) =>
      Schema.decodeUnknownExit(Plan)({ ...planJson, chunks: [{ ...batchChunk, owns: [{ path: writer, new: lines }] }] })

    const owned: ReadonlyArray<Span> | undefined = decode({ ...planJson, chunks: [{ ...batchChunk, owns: [{ path: writer, new: ["3", "5-7"] }] }] })
      .chunks[0].owns[0]?.new
    assert.deepStrictEqual(owned, spans([3, 3], [5, 7]))
    for (const lines of [["7-5"], ["L5"], []]) assert.isTrue(owning(lines)._tag === "Failure")
  })

  it("refuses chunk ids that are not kebab-case, and the id stackdiff keeps for new changes", () => {
    for (const chunkId of ["Write Batch", "new-changes"]) {
      assert.isTrue(Schema.decodeUnknownExit(Plan)({ ...planJson, chunks: [{ ...batchChunk, id: chunkId }] })._tag === "Failure")
    }
  })
})

describe("checkPlan (R01, R02, R14, S-35)", () => {
  const cases: ReadonlyArray<{ readonly name: string; readonly plan: Plan; readonly tag: PlanProblem["_tag"]; readonly problems: ReadonlyArray<PlanProblem> }> = [
    {
      name: "a changed line no chunk owns",
      plan: withChunks(() => [batchChunk, { ...retryChunk, owns: [{ path: clock }] }]),
      tag: "Unowned",
      problems: [{ _tag: "Unowned", path: writer, hunk: "@@ -1,2 +1,3 @@", new: spans([2, 2]), old: [] }]
    },
    {
      name: "a file with no hunks no chunk names",
      plan: withChunks(() => [batchChunk, { ...retryChunk, owns: [{ path: writer, new: ["2"] }] }]),
      tag: "Unowned",
      problems: [{ _tag: "Unowned", path: clock, hunk: null, new: [], old: [] }]
    },
    {
      name: "a changed line two chunks own",
      plan: withChunks(() => [batchChunk, { ...retryChunk, owns: [{ path: writer, new: ["1-2"] }, { path: clock }] }]),
      tag: "OwnedTwice",
      problems: [{
        _tag: "OwnedTwice",
        path: writer,
        hunk: "@@ -1,2 +1,3 @@",
        chunks: [id("batch"), id("retry")],
        new: spans([1, 1]),
        old: []
      }]
    },
    {
      name: "a path that is not in the diff",
      plan: withChunks((chunks) => [{ ...batchChunk, owns: [...batchChunk.owns, { path: "nope.ts" }] }, chunks[1]]),
      tag: "UnknownFile",
      problems: [{ _tag: "UnknownFile", chunk: id("batch"), path: path("nope.ts") }]
    },
    {
      name: "a chunk that owns only unchanged lines",
      plan: withChunks((chunks) => [...chunks, { ...retryChunk, id: "idle", owns: [{ path: writer, new: ["3"] }] }]),
      tag: "EmptyChunk",
      problems: [{ _tag: "EmptyChunk", chunk: id("idle") }]
    },
    {
      name: "two chunks with one id",
      plan: withChunks((chunks) => [...chunks, { ...retryChunk, owns: [{ path: writer, new: ["3"] }] }]),
      tag: "DuplicateChunk",
      problems: [{ _tag: "DuplicateChunk", chunk: id("retry") }]
    },
    {
      name: "a dependency on an id that does not exist",
      plan: withChunks(() => [batchChunk, { ...retryChunk, dependsOn: ["ghost"] }]),
      tag: "UnknownDependency",
      problems: [{ _tag: "UnknownDependency", chunk: id("retry"), dependsOn: id("ghost") }]
    },
    {
      name: "a chunk that depends on a later one",
      plan: withChunks((chunks) => [{ ...batchChunk, dependsOn: ["retry"] }, chunks[1]]),
      tag: "LaterDependency",
      problems: [{ _tag: "LaterDependency", chunk: id("batch"), dependsOn: id("retry") }]
    },
    {
      name: "a chunk that depends on itself",
      plan: withChunks((chunks) => [{ ...batchChunk, dependsOn: ["batch"] }, chunks[1]]),
      tag: "LaterDependency",
      problems: [{ _tag: "LaterDependency", chunk: id("batch"), dependsOn: id("batch") }]
    },
    {
      name: "a handoff naming an unknown chunk",
      plan: decode({
        ...planJson,
        overview: { ...planJson.overview, handoffs: [{ symbol: "Batch", from: "ghost", to: ["retry"], note: "" }] }
      }),
      tag: "UnknownChunk",
      problems: [{ _tag: "UnknownChunk", chunk: id("ghost") }]
    },
    {
      name: "an edge to a node that does not exist",
      plan: decode({
        ...planJson,
        overview: { ...planJson.overview, wiring: { ...planJson.overview.wiring, edges: [{ from: "write", to: "nowhere" }] } }
      }),
      tag: "UnknownNode",
      problems: [{ _tag: "UnknownNode", node: "nowhere" }]
    },
    {
      name: "two nodes with one id",
      plan: decode({
        ...planJson,
        overview: {
          ...planJson.overview,
          wiring: { ...planJson.overview.wiring, nodes: [...planJson.overview.wiring.nodes, { id: "store", kind: "outside", name: "db" }] }
        }
      }),
      tag: "DuplicateNode",
      problems: [{ _tag: "DuplicateNode", node: "store" }]
    }
  ]

  it("accepts a plan that puts every changed line in exactly one chunk, in dependency order", () => {
    assert.deepStrictEqual(checkPlan(plan, atPlan), [])
  })

  it("accepts a chunk that names one file twice over the same lines", () => {
    const twice = withChunks((chunks) => [{ ...batchChunk, owns: [...batchChunk.owns, { path: writer, new: ["1"] }] }, chunks[1]])
    assert.deepStrictEqual(checkPlan(twice, atPlan), [])
  })

  for (const { name, plan, tag, problems } of cases) {
    it(`refuses ${name}`, () => {
      assert.deepStrictEqual(checkPlan(plan, atPlan).filter((problem) => problem._tag === tag), problems)
    })
  }
})

const hunksOf = (diff: Diff | undefined, chunk: string, file: FilePath) =>
  planStack(plan, diff ?? atPlan, atPlanHead).chunks.find((candidate) => candidate.id === chunk)?.files
    .find((candidate) => candidate.path === file)?.hunks

const titles = (stack: ReturnType<typeof planStack>) => stack.chunks.map((chunk) => chunk.id)

describe("planStack at the plan's head", () => {
  const stack = planStack(plan, atPlan, atPlanHead)

  it("keeps the plan's order, titles, summaries and dependencies", () => {
    assert.deepStrictEqual(
      stack.chunks.map((chunk) => [chunk.id, chunk.title, chunk.dependsOn]),
      [[id("batch"), "Queue frames in a batch", []], [id("retry"), "Retry a failed commit", [id("batch")]]]
    )
  })

  it("cuts a hunk two chunks share into pieces numbered as at head and base", () => {
    assert.deepStrictEqual([hunksOf(undefined, "batch", writer), hunksOf(undefined, "retry", writer)], [
      [hunk(1, 1, [del("import flush"), add("import batch")])],
      [hunk(2, 2, [add("import retry"), context("shared")])]
    ])
  })

  it("puts every changed line in exactly one chunk", () => {
    const placed = stack.chunks.flatMap((chunk) => chunk.files.flatMap((file) => file.hunks.flatMap((h) => h.lines)))
    assert.deepStrictEqual(
      placed.filter((line) => line.kind !== "context").map((line) => line.text).toSorted(),
      ["enqueue", "import batch", "import flush", "import retry", "type Batch"]
    )
  })

  it("gives a file with no hunks to the chunk that names it", () => {
    assert.deepStrictEqual(stack.chunks[1]?.files.map((file) => file.path), [writer, clock])
  })
})

describe("planStack after new commits (R03, S-27, §12)", () => {
  const atHead = planStack(plan, atPlan, atPlanHead)
  const hashes = (stack: ReturnType<typeof planStack>) => stack.chunks.map((chunk) => [chunk.id, chunk.hash])
  const dropTopTwo = Modified.make({ path: writer, hunks: [hunk(1, 0, [del("main 1"), del("main 2")])] })

  it("follows a shift from a rebase: same chunks, same hashes, new numbers", () => {
    const shifted = { files: [imports(3), batchFile, clockMove] }
    const stack = planStack(plan, shifted, traceBack({ files: [dropTopTwo] }, { files: [dropTopTwo] }))

    assert.deepStrictEqual(hashes(stack), hashes(atHead))
    assert.deepStrictEqual(stack.chunks[1]?.files[0]?.hunks[0]?.newStart, 4)
  })

  it("keeps a line added inside a chunk's hunk in that chunk, which changes its hash only", () => {
    const edited = { files: [imports(1, [add("import commit")]), batchFile, clockMove] }
    const sincePlan = Modified.make({ path: writer, hunks: [hunk(2, 1, [del("import commit")])] })
    const stack = planStack(plan, edited, traceBack({ files: [sincePlan] }, null))

    assert.deepStrictEqual(stack.chunks[0]?.files[0]?.hunks[0]?.lines, [
      del("import flush"),
      add("import batch"),
      add("import commit")
    ])
    assert.notStrictEqual(stack.chunks[0]?.hash, atHead.chunks[0]?.hash)
    assert.strictEqual(stack.chunks[1]?.hash, atHead.chunks[1]?.hash)
  })

  it("puts a hunk with no planned line in one New changes chunk at the end", () => {
    const metricsFile = Added.make({ path: metrics, hunks: [hunk(0, 1, [add("count()")])] })
    const gone = Deleted.make({ path: metrics, hunks: [hunk(1, 0, [del("count()")])] })
    const stack = planStack(plan, { files: [...atPlan.files, metricsFile] }, traceBack({ files: [gone] }, null))

    assert.deepStrictEqual(titles(stack), [id("batch"), id("retry"), newChangesId])
    assert.deepStrictEqual(stack.chunks[2]?.files, [metricsFile])
    assert.deepStrictEqual(hashes(stack).slice(0, 2), hashes(atHead))
  })

  it("drops a chunk whose code was all reverted", () => {
    const reverted = { files: [Modified.make({ path: writer, hunks: [hunk(1, 1, [del("import flush"), add("import batch"), context("shared")])] }), batchFile] }
    const sincePlan = Modified.make({ path: writer, hunks: [hunk(1, 2, [add("import retry")])] })
    const stack = planStack(plan, reverted, traceBack({ files: [sincePlan] }, null))

    assert.deepStrictEqual(titles(stack), [id("batch")])
  })
})

describe("clipToChunk", () => {
  const stack = planStack(plan, atPlan, atPlanHead)
  const sinceReview: ReadonlyArray<FileDiff> = [
    Modified.make({ path: writer, hunks: [hunk(2, 2, [del("import retrying"), add("import retry")])] })
  ]

  it("keeps a split file's hunks that touch the chunk's own lines at head", () => {
    assert.deepStrictEqual(
      [clipToChunk(stack, stack.chunks[0]!, sinceReview), clipToChunk(stack, stack.chunks[1]!, sinceReview)],
      [[], sinceReview]
    )
  })

  it("cuts a hunk that git merges back, as with whitespace hidden, to the chunk's own lines", () => {
    const merged = [imports(1)]
    assert.deepStrictEqual(
      [clipToChunk(stack, stack.chunks[0]!, merged), clipToChunk(stack, stack.chunks[1]!, merged)],
      [[{ ...imports(1), hunks: hunksOf(undefined, "batch", writer)! }], [{ ...imports(1), hunks: hunksOf(undefined, "retry", writer)! }]]
    )
  })

  it("keeps lines a chunk only deletes, between another chunk's lines, in that chunk", () => {
    const between = Modified.make({ path: writer, hunks: [hunk(1, 1, [add("a"), del("x"), add("b")])] })
    const split = planStack(
      withChunks(() => [{ ...batchChunk, owns: [{ path: writer, new: ["1-2"] }] }, { ...retryChunk, owns: [{ path: writer, old: ["1"] }] }]),
      { files: [between] },
      atPlanHead
    )
    assert.deepStrictEqual(clipToChunk(split, split.chunks[1]!, [between]), [
      { ...between, hunks: [hunk(1, 1, [del("x")])] }
    ])
  })

  it("keeps every hunk of a file the chunk holds alone", () => {
    const batchEdit = [Added.make({ path: batch, hunks: [hunk(0, 9, [add("later")])] })]
    assert.deepStrictEqual(clipToChunk(stack, stack.chunks[0]!, batchEdit), batchEdit)
  })
})
