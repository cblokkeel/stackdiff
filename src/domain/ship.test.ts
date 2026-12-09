import { assert, describe, it } from "@effect/vitest"
import type { FileDiff, Hunk } from "./diff"
import { ChunkId, CommitSha, ContentHash, FilePath, PrNumber, PushId, ShipId } from "./ids"
import type { ChunkReview } from "./review"
import {
  approvedPrefix,
  applyHunks,
  draftPr,
  type Fetched,
  type GitHubPr,
  isClosedSelection,
  neededBy,
  type NextStep,
  numberRanges,
  pickTool,
  prStatus,
  type PrStatus,
  type PrView,
  prViews,
  type Pushed,
  shipBlocked,
  type Shipped,
  shipSelection,
  shipTarget,
  sliceFiles,
  type StackToolSetting,
  type ToolSignals,
  unshipped,
  verdict
} from "./ship"
import { chunkHash } from "./stack"

const id = ChunkId.make
const approved: ChunkReview = { _tag: "Approved" }
const unreviewed: ChunkReview = { _tag: "Unreviewed" }

const planChunks = [
  { id: id("write-batch"), num: 1, dependsOn: [] },
  { id: id("commit-draft"), num: 2, dependsOn: [id("write-batch")] },
  { id: id("retry-commit"), num: 3, dependsOn: [] },
  { id: id("writer-commits"), num: 4, dependsOn: [id("write-batch"), id("commit-draft"), id("retry-commit")] },
  { id: id("drop-legacy"), num: 5, dependsOn: [id("writer-commits")] }
]

const ids = (...nums: ReadonlyArray<number>) => nums.map((num) => planChunks[num - 1]!.id)

describe("shipSelection (S-20: ticking ticks what it depends on, unticking unticks what depends on it)", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<number>, number, ReadonlyArray<number>]> = [
    ["tick 04: its dependencies come along", [1, 2, 3], 4, [1, 2, 3, 4]],
    ["tick 05 alone: the whole chain under it", [], 5, [1, 2, 3, 4, 5]],
    ["tick a chunk with no dependencies", [], 3, [3]],
    ["untick 02: 04 needs it and 05 needs 04", [1, 2, 3, 4, 5], 2, [1, 3]],
    ["untick the top chunk", [1, 2, 3, 4, 5], 5, [1, 2, 3, 4]],
    ["untick a chunk nothing depends on", [1, 3], 3, [1]]
  ]

  for (const [name, ticked, toggle, expected] of cases) {
    it(name, () => {
      assert.deepStrictEqual(shipSelection(planChunks, ids(...ticked), ids(toggle)[0]!), ids(...expected))
    })
  }

  it("per-file stacks have no dependencies: a tick is just that chunk", () => {
    const files = [{ id: id("file:a.ts"), dependsOn: [] }, { id: id("file:b.ts"), dependsOn: [] }]

    assert.deepStrictEqual(shipSelection(files, [id("file:b.ts")], id("file:a.ts")), [id("file:a.ts"), id("file:b.ts")])
  })

  it("ignores dependencies already shipped (not in the list)", () => {
    const rest = planChunks.slice(3)

    assert.deepStrictEqual(shipSelection(rest, [], id("drop-legacy")), ids(4, 5))
  })
})

const withReviews = (...approvedNums: ReadonlyArray<number>) =>
  planChunks.map((chunk) => ({ ...chunk, review: approvedNums.includes(chunk.num) ? approved : unreviewed }))

describe("approvedPrefix (what Open PR counts and ticks): chunks 01..k all approved, no gap", () => {
  const changed: ChunkReview = { _tag: "Changed", since: CommitSha.make("old"), interdiff: null }
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<ChunkReview>, ReadonlyArray<number>]> = [
    ["01 and 05 approved: only 01", [approved, unreviewed, unreviewed, unreviewed, approved], [1]],
    ["01 to 03 approved", [approved, approved, approved, unreviewed, unreviewed], [1, 2, 3]],
    ["every chunk approved", [approved, approved, approved, approved, approved], [1, 2, 3, 4, 5]],
    ["01 not approved: nothing, whatever follows", [unreviewed, approved, approved, approved, approved], []],
    ["a chunk changed since its approval ends the prefix", [approved, changed, approved, approved, approved], [1]],
    ["nothing approved", [unreviewed, unreviewed, unreviewed, unreviewed, unreviewed], []],
    ["an empty stack", [], []]
  ]

  for (const [name, reviews, expected] of cases) {
    it(name, () => {
      const chunks = reviews.map((review, index) => ({ ...planChunks[index]!, review }))
      assert.deepStrictEqual(approvedPrefix(chunks), ids(...expected))
    })
  }
})

describe("neededBy", () => {
  it("tags an unapproved chunk ticked because a ticked chunk depends on it", () => {
    assert.deepStrictEqual(neededBy(withReviews(1, 2, 3), ids(1, 2, 3, 4, 5)), new Map([[id("writer-commits"), 5]]))
  })

  it("leaves approved dependencies untagged", () => {
    assert.deepStrictEqual(neededBy(withReviews(1, 2, 3, 4), ids(1, 2, 3, 4)), new Map())
  })
})

describe("isClosedSelection (the server's check)", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<ChunkId>, boolean]> = [
    ["closed under dependencies", ids(1, 2), true],
    ["missing a dependency", ids(2), false],
    ["empty", [], false],
    ["an unknown chunk", [id("nope")], false]
  ]
  for (const [name, ticked, expected] of cases) {
    it(name, () => assert.strictEqual(isClosedSelection(planChunks, ticked), expected))
  }
})

describe("numberRanges", () => {
  const cases: ReadonlyArray<readonly [ReadonlyArray<number>, string]> = [
    [[5, 7, 8, 9], "05, 07–09"],
    [[2, 4, 5], "02, 04–05"],
    [[3], "03"],
    [[], ""]
  ]
  for (const [nums, expected] of cases) {
    it(`${nums.join(",")} -> ${expected}`, () => assert.strictEqual(numberRanges(nums), expected))
  }
})

describe("draftPr (title and description from the ticked chunks' summaries)", () => {
  const batch = { num: 1, title: "Queue frames in a WriteBatch", summary: "Adds `WriteBatch`, with tests.\nNothing uses it yet." }
  const retry = { num: 3, title: "Retry a failed commit", summary: "`retryCommit()` retries.\nStands alone." }
  const long = { num: 4, title: "Writer commits batches instead of flushing them one by one", summary: null }

  it("one chunk: its title, its summary's first line", () => {
    assert.deepStrictEqual(draftPr([batch], 5), {
      title: "Queue frames in a WriteBatch",
      body: "Ships 1 of the 5 chunks in this stack.\n\n- Queue frames in a WriteBatch (01): Adds `WriteBatch`, with tests."
    })
  })

  it("a few chunks: the titles joined", () => {
    assert.strictEqual(draftPr([batch, retry], 5).title, "Queue frames in a WriteBatch; Retry a failed commit")
  })

  it("too long to join: the first title and how many more", () => {
    assert.strictEqual(draftPr([batch, retry, long], 5).title, "Queue frames in a WriteBatch and 2 more")
  })

  it("every chunk, and per-file chunks without a summary", () => {
    assert.deepStrictEqual(draftPr([long], 1), {
      title: long.title,
      body: `Ships all 1 chunks of this stack.\n\n- ${long.title} (04)`
    })
  })
})

const number = PrNumber.make

const github = (overrides: Partial<GitHubPr>): GitHubPr => ({
  number: number(1290),
  state: "open",
  draft: false,
  decision: "none",
  comments: 0,
  ...overrides
})

describe("prStatus (S-23, section 03)", () => {
  const cases: ReadonlyArray<readonly [string, Partial<GitHubPr>, PrStatus]> = [
    ["a draft", { draft: true }, { _tag: "Draft" }],
    ["ready for review", {}, { _tag: "Published" }],
    ["review comments", { comments: 3 }, { _tag: "WaitingForChanges", comments: 3 }],
    ["changes requested", { decision: "changes_requested", comments: 1 }, { _tag: "WaitingForChanges", comments: 1 }],
    ["approved, even with comments", { decision: "approved", comments: 2 }, { _tag: "Approved" }],
    ["merged", { state: "merged", decision: "approved" }, { _tag: "Merged" }],
    ["closed", { state: "closed", draft: true }, { _tag: "Closed" }],
    ["reopened: open again", { state: "open", draft: true }, { _tag: "Draft" }]
  ]
  for (const [name, pr, expected] of cases) {
    it(name, () => assert.deepStrictEqual(prStatus(github(pr)), expected))
  }
})

const sha = CommitSha.make
const hash = ContentHash.make
const head = sha("head")

const shipped = (n: number, chunkIds: ReadonlyArray<ChunkId> | "branch"): Shipped => ({
  id: ShipId.make(`sh-${n}`),
  number: number(1289 + n),
  url: `https://github.invalid/pull/${1289 + n}`,
  head: chunkIds === "branch" ? "feature" : `feature-${n}`,
  cover: chunkIds === "branch" ? { _tag: "Branch" } : { _tag: "Chunks", ids: chunkIds }
})

const pushed = (n: number, onto: string, hashes: Record<string, string>, commit = `c${n}`): Pushed => ({
  id: PushId.make(`p-${n}-${commit}`),
  pr: ShipId.make(`sh-${n}`),
  commit: sha(commit),
  onto,
  on: sha("base"),
  built: sha(commit),
  hashes: Object.entries(hashes).map(([chunk, h]) => ({ chunk: id(chunk), hash: hash(h) }))
})

const current = [
  { id: id("a"), hash: hash("a1") },
  { id: id("b"), hash: hash("b1") },
  { id: id("c"), hash: hash("c1") }
]

const fetched = (entries: ReadonlyArray<readonly [number, Partial<GitHubPr>]>): ReadonlyMap<PrNumber, Fetched> =>
  new Map(entries.map(([n, pr]) => [number(n), { pr: github({ number: number(n), ...pr }), unreachable: null }]))

const nextSteps = (input: {
  readonly shipped: ReadonlyArray<Shipped>
  readonly pushes: ReadonlyArray<Pushed>
  readonly chunks?: typeof current
  readonly head?: CommitSha
  readonly base?: CommitSha
  readonly github?: ReadonlyMap<PrNumber, Fetched>
}) =>
  prViews({
    shipped: input.shipped,
    pushes: input.pushes,
    chunks: input.chunks ?? current,
    head: input.head ?? head,
    base: input.base ?? sha("base"),
    baseRef: "origin/main",
    github: input.github ?? new Map()
  }).map((pr) => pr.next)

const none: NextStep = { _tag: "None" }
const push: NextStep = { _tag: "Push" }

describe("prViews: what each PR needs next (S-21, S-22)", () => {
  const two = [shipped(1, [id("a")]), shipped(2, [id("b")])]
  const upToDate = [pushed(1, "main", { a: "a1" }), pushed(2, "feature-1", { b: "b1" })]
  const cases: ReadonlyArray<readonly [string, Parameters<typeof nextSteps>[0], ReadonlyArray<NextStep>]> = [
    ["both up to date", { shipped: two, pushes: upToDate }, [none, none]],
    ["a chunk of #1290 changed: push it", { shipped: two, pushes: upToDate, chunks: [{ ...current[0]!, hash: hash("a2") }, ...current.slice(1)] }, [push, none]],
    ["a shipped chunk left the stack: push it", { shipped: two, pushes: upToDate, chunks: current.slice(1) }, [push, none]],
    ["both changed: only the lowest pushes first", {
      shipped: two,
      pushes: upToDate,
      chunks: [{ ...current[0]!, hash: hash("a2") }, { ...current[1]!, hash: hash("b2") }, current[2]!]
    }, [push, none]],
    ["after pushing the lower one, the upper one", {
      shipped: two,
      pushes: [...upToDate, pushed(1, "main", { a: "a2" }, "c1b")],
      chunks: [{ ...current[0]!, hash: hash("a2") }, { ...current[1]!, hash: hash("b2") }, current[2]!]
    }, [none, push]],
    ["the branch was rebased onto a newer base: #1290 pushes onto it first", {
      shipped: two,
      pushes: upToDate,
      base: sha("newer")
    }, [push, none]],
    ["#1290 already sits on the newer base", {
      shipped: two,
      pushes: [...upToDate, { ...pushed(1, "main", { a: "a1" }, "c1b"), on: sha("newer") }],
      base: sha("newer")
    }, [none, none]],
    ["#1290 merged: retarget #1291 onto main", {
      shipped: two,
      pushes: upToDate,
      github: fetched([[1290, { state: "merged" }]])
    }, [none, { _tag: "Retarget", onto: "main" }]],
    ["#1290 closed without merge: #1291 stays on it", {
      shipped: two,
      pushes: upToDate,
      github: fetched([[1290, { state: "closed" }]])
    }, [none, none]],
    ["retargeted already", {
      shipped: two,
      pushes: [...upToDate, pushed(2, "main", { b: "b1" }, "c2b")],
      github: fetched([[1290, { state: "merged" }]])
    }, [none, none]],
    ["whole branch: the head moved", { shipped: [shipped(1, "branch")], pushes: [pushed(1, "main", {}, "old")] }, [push]],
    ["whole branch: pushed at head", { shipped: [shipped(1, "branch")], pushes: [pushed(1, "main", {}, "head")] }, [none]],
    ["#1290 closed, its chunk shipped again in #1291 off main: no retarget onto the closed branch", {
      shipped: [shipped(1, [id("a")]), shipped(2, [id("a")])],
      pushes: [pushed(1, "main", { a: "a1" }), pushed(2, "main", { a: "a1" })],
      github: fetched([[1290, { state: "closed" }]])
    }, [none, none]],
    ["merged PRs need nothing", {
      shipped: [shipped(1, "branch")],
      pushes: [pushed(1, "main", {}, "old")],
      github: fetched([[1290, { state: "merged" }]])
    }, [none]]
  ]
  for (const [name, input, expected] of cases) {
    it(name, () => assert.deepStrictEqual(nextSteps(input), expected))
  }

  it("a whole-branch PR holds every chunk; a slice holds its own", () => {
    const views = prViews({
      shipped: [shipped(1, "branch")],
      pushes: [pushed(1, "main", {}, "head")],
      chunks: current,
      head,
      base: sha("base"),
      baseRef: "main",
      github: new Map([[number(1290), { pr: null, unreachable: "gh: could not resolve host" }]])
    })
    assert.deepStrictEqual(views.map((pr) => [pr.chunks, pr.status, pr.unreachable]), [
      [[id("a"), id("b"), id("c")], null, "gh: could not resolve host"]
    ])
  })
})

const prView = (n: number, chunks: ReadonlyArray<string>, status: PrStatus | null, next: NextStep = none): PrView => ({
  number: number(1289 + n),
  url: "",
  head: `feature-${n}`,
  commit: sha(`c${n}`),
  chunks: chunks.map((chunk) => id(chunk)),
  status,
  unreachable: null,
  next
})

describe("verdict (S-19, section 13)", () => {
  const merged: PrStatus = { _tag: "Merged" }
  const closed: PrStatus = { _tag: "Closed" }
  const draft: PrStatus = { _tag: "Draft" }
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<PrView>, ReturnType<typeof verdict>]> = [
    ["no PR", [], { _tag: "Open" }],
    ["every chunk in a merged PR", [prView(1, ["a", "b", "c"], merged)], { _tag: "Locked", reason: "#1290 merged" }],
    ["every chunk in a closed PR", [prView(1, ["a", "b", "c"], closed)], { _tag: "Locked", reason: "#1290 closed" }],
    ["the bottom merged, the rest still on the stack", [prView(1, ["a"], merged)], { _tag: "Open" }],
    ["the bottom merged, the rest in an open PR", [prView(1, ["a"], merged), prView(2, ["b", "c"], draft)], { _tag: "Open" }],
    ["both merged", [prView(1, ["a"], merged), prView(2, ["b", "c"], merged)], { _tag: "Locked", reason: "2 PRs merged" }],
    ["one merged, one closed", [prView(1, ["a"], merged), prView(2, ["b", "c"], closed)], { _tag: "Locked", reason: "2 PRs merged or closed" }],
    ["status not known yet", [prView(1, ["a", "b", "c"], null)], { _tag: "Open" }],
    ["closed, then shipped again in an open PR", [prView(1, ["a", "b", "c"], closed), prView(2, ["a", "b", "c"], draft)], {
      _tag: "Open"
    }]
  ]
  for (const [name, prs, expected] of cases) {
    it(name, () => assert.deepStrictEqual(verdict(prs, current), expected))
  }
})

describe("unshipped (what the Open PR dialog offers)", () => {
  const merged: PrStatus = { _tag: "Merged" }
  const closed: PrStatus = { _tag: "Closed" }
  const draft: PrStatus = { _tag: "Draft" }
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<PrView>, ReadonlyArray<string>]> = [
    ["no PR", [], ["a", "b", "c"]],
    ["in an open PR", [prView(1, ["a"], draft)], ["b", "c"]],
    ["in a merged PR", [prView(1, ["a"], merged)], ["b", "c"]],
    ["in a closed PR: free to ship again", [prView(1, ["a", "b"], closed)], ["a", "b", "c"]],
    ["closed, then shipped again", [prView(1, ["a", "b"], closed), prView(2, ["a"], draft)], ["b", "c"]],
    ["status not known yet", [prView(1, ["a"], null)], ["b", "c"]]
  ]
  for (const [name, prs, expected] of cases) {
    it(name, () => assert.deepStrictEqual(unshipped(current, prs).map((chunk) => chunk.id), expected.map((chunk) => id(chunk))))
  }
})

describe("shipTarget (S-20 all ticked, S-22 stacked)", () => {
  const input = { branch: "feature", baseRef: "origin/main", chunks: 5 }
  it("everything ticked, nothing shipped: the branch as is", () => {
    assert.deepStrictEqual(shipTarget({ ...input, prs: [], ticked: 5 }), { _tag: "WholeBranch", branch: "feature", onto: "main" })
  })
  it("part of the stack: a new branch off the base", () => {
    assert.deepStrictEqual(shipTarget({ ...input, prs: [], ticked: 3 }), { _tag: "Slice", branch: "feature-1", onto: "main", on: null })
  })
  it("more later: on top of the last PR", () => {
    assert.deepStrictEqual(
      shipTarget({ ...input, prs: [prView(1, ["a"], { _tag: "Draft" })], ticked: 1 }),
      { _tag: "Slice", branch: "feature-2", onto: "feature-1", on: sha("c1") }
    )
  })
  it("the last PR closed: on the PR under it, as if the closed one were not there", () => {
    assert.deepStrictEqual(
      shipTarget({ ...input, prs: [prView(1, ["a"], { _tag: "Draft" }), prView(2, ["b"], { _tag: "Closed" })], ticked: 1 }),
      { _tag: "Slice", branch: "feature-3", onto: "feature-1", on: sha("c1") }
    )
  })
  it("the only PR closed: a new branch off the base", () => {
    assert.deepStrictEqual(
      shipTarget({ ...input, prs: [prView(1, ["a", "b", "c", "d", "e"], { _tag: "Closed" })], ticked: 5 }),
      { _tag: "Slice", branch: "feature-2", onto: "main", on: null }
    )
  })
  it("the last PR merged: onto the base, still built on its commit", () => {
    assert.deepStrictEqual(
      shipTarget({ ...input, prs: [prView(1, ["a"], { _tag: "Merged" })], ticked: 1 }),
      { _tag: "Slice", branch: "feature-2", onto: "main", on: sha("c1") }
    )
  })
})

describe("shipBlocked", () => {
  const chunks = [{ id: id("a"), num: 1, review: approved }, { id: id("b"), num: 2, review: unreviewed }]
  const cases: ReadonlyArray<readonly [string, Parameters<typeof shipBlocked>[0], string | null]> = [
    ["an approved chunk to ship", { branch: "feature", prs: [], chunks }, null],
    ["detached HEAD", { branch: null, prs: [], chunks }, "Check out a branch to open a PR"],
    ["the first chunk left to ship is not approved", { branch: "feature", prs: [prView(1, ["a"], null)], chunks }, "Approve 02 first"],
    ["a later chunk approved does not count", { branch: "feature", prs: [], chunks: [chunks[1]!, { ...chunks[0]!, num: 3 }] }, "Approve 02 first"],
    ["nothing left to ship", { branch: "feature", prs: [prView(1, ["a", "b"], null)], chunks }, "Nothing left to ship"],
    ["a PR to push first", { branch: "feature", prs: [prView(1, ["b"], null, push)], chunks }, "Push #1290 first"],
    ["a PR to restack first", {
      branch: "feature",
      prs: [prView(1, ["b"], null, { _tag: "Retarget", onto: "main" })],
      chunks
    }, "Restack #1290 onto main first"]
  ]
  for (const [name, view, expected] of cases) {
    it(name, () => assert.strictEqual(shipBlocked(view), expected))
  }
})

const hunk = (oldStart: number, newStart: number, lines: ReadonlyArray<readonly [" " | "+" | "-", string]>): Hunk => ({
  oldStart,
  oldLines: lines.filter(([kind]) => kind !== "+").length,
  newStart,
  newLines: lines.filter(([kind]) => kind !== "-").length,
  section: "",
  lines: lines.map(([kind, text]) => ({ kind: kind === " " ? "context" : kind === "+" ? "add" : "del", text }))
})

const writerBase = "a\nb\nc\nd\ne\n"
const topPiece = hunk(1, 1, [["-", "a"], ["+", "A"], [" ", "b"]])
const insertPiece = hunk(3, 3, [["+", "c2"]])
const bottomPiece = hunk(5, 6, [["-", "e"], ["+", "E"]])

describe("applyHunks (a split file: base + only the shipped chunks' lines)", () => {
  const writerHead = "A\nb\nc\nc2\nd\nE\n"
  const cases: ReadonlyArray<readonly [string, string, ReadonlyArray<Hunk>, string | null, string | null]> = [
    ["nothing shipped", writerBase, [], writerHead, writerBase],
    ["only the top piece", writerBase, [topPiece], writerHead, "A\nb\nc\nd\ne\n"],
    ["only the insertion", writerBase, [insertPiece], writerHead, "a\nb\nc\nc2\nd\ne\n"],
    ["top and bottom", writerBase, [topPiece, bottomPiece], writerHead, "A\nb\nc\nd\nE\n"],
    ["every piece equals head", writerBase, [topPiece, insertPiece, bottomPiece], writerHead, writerHead],
    ["a new file's first lines", "", [hunk(0, 1, [["+", "x"], ["+", "y"]])], "x\ny\n", "x\ny\n"],
    ["a new file without a final newline", "", [hunk(0, 1, [["+", "x"]])], "x", "x"],
    ["deleting every line", "a\n", [hunk(1, 0, [["-", "a"]])], null, ""],
    ["no final newline in the base", "a\nb", [hunk(2, 2, [["-", "b"], ["+", "B"]])], "a\nB", "a\nB"],
    ["the shipped piece adds the final newline", "a\nb", [hunk(2, 2, [["-", "b"], ["+", "b"]])], "a\nb\n", "a\nb\n"],
    ["the shipped piece drops the final newline", "a\nb\n", [hunk(2, 2, [["-", "b"], ["+", "B"]])], "a\nB", "a\nB"],
    ["the piece that drops it stays: the base's newline", "a\nb\n", [hunk(1, 1, [["-", "a"], ["+", "A"]])], "A\nB", "A\nb\n"],
    ["a line that isn't in the base", writerBase, [hunk(2, 2, [["-", "zz"]])], writerHead, null],
    ["hunks out of order overlap", writerBase, [bottomPiece, topPiece], writerHead, null]
  ]
  for (const [name, base, hunks, head, expected] of cases) {
    it(name, () => assert.strictEqual(applyHunks(base, hunks, head), expected))
  }
})

const path = FilePath.make

const chunkOf = (name: string, files: ReadonlyArray<FileDiff>) => ({
  id: id(name),
  hash: chunkHash(files),
  title: name,
  summary: null,
  dependsOn: [],
  files
})

describe("sliceFiles", () => {
  const stack = [
    chunkOf("one", [
      { _tag: "Modified", path: path("writer.ts"), hunks: [topPiece, bottomPiece] },
      { _tag: "Renamed", from: path("flush.ts"), path: path("commit.ts"), similarity: 90, hunks: [] }
    ]),
    chunkOf("two", [
      { _tag: "Modified", path: path("writer.ts"), hunks: [insertPiece] },
      { _tag: "Deleted", path: path("legacy.ts"), hunks: [hunk(1, 0, [["-", "old"]])] },
      { _tag: "Added", path: path("new.ts"), hunks: [hunk(0, 1, [["+", "x"]])] }
    ])
  ]

  it("a file only shipped chunks hold comes from head; a split file is applied", () => {
    assert.deepStrictEqual(sliceFiles(stack, [id("one")]), [
      { _tag: "Applied", path: path("writer.ts"), from: path("writer.ts"), drop: null, hunks: [topPiece, bottomPiece] },
      { _tag: "FromHead", path: path("commit.ts"), drop: path("flush.ts") }
    ])
  })

  it("deleted and added files, and a split file whose other part ships too", () => {
    assert.deepStrictEqual(sliceFiles(stack, [id("two"), id("one")]), [
      { _tag: "FromHead", path: path("writer.ts"), drop: null },
      { _tag: "FromHead", path: path("commit.ts"), drop: path("flush.ts") },
      { _tag: "Removed", path: path("legacy.ts") },
      { _tag: "FromHead", path: path("new.ts"), drop: null }
    ])
  })
})

describe("pickTool (detection, overridable by the setting)", () => {
  const signals = (graphiteRepo: boolean, ghStackInstalled: boolean, ghStackRepo: boolean): ToolSignals => ({
    graphiteRepo,
    ghStackInstalled,
    ghStackRepo
  })
  const cases: ReadonlyArray<readonly [string, StackToolSetting, ToolSignals, string]> = [
    ["nothing set up", "detect", signals(false, false, false), "git"],
    ["a Graphite repo", "detect", signals(true, false, false), "graphite"],
    ["gh stack installed and used here", "detect", signals(false, true, true), "gh-stack"],
    ["gh stack installed, not used here", "detect", signals(false, true, false), "git"],
    ["gh stack metadata but no extension", "detect", signals(false, false, true), "git"],
    ["both: Graphite wins", "detect", signals(true, true, true), "graphite"],
    ["the setting wins", "git", signals(true, true, true), "git"],
    ["the setting picks gh stack", "gh-stack", signals(false, false, false), "gh-stack"]
  ]
  for (const [name, setting, given, expected] of cases) {
    it(name, () => assert.strictEqual(pickTool(setting, given), expected))
  }
})
