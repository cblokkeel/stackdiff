import { assert, describe, it } from "@effect/vitest"
import { Result } from "effect"
import type { FileDiff, Hunk } from "./diff"
import { ChunkId, CommitSha, ContentHash, FilePath, PrNumber, PushId, ShipId } from "./ids"
import type { ChunkReview } from "./review"
import {
  approvedPrefix,
  applyHunks,
  BranchTemplate,
  branchNames,
  type Fetched,
  type GitHubPr,
  graphiteLink,
  prSite,
  type NextStep,
  numberRanges,
  isBranchName,
  parseTemplate,
  parseTitleTemplate,
  prCheckDue,
  prStatus,
  prsToDescribe,
  prTemplatePaths,
  type PrStatus,
  prText,
  prTitle,
  type PrView,
  prViews,
  type Pushed,
  rebuildFrom,
  nextStepLabel,
  rebuiltChunks,
  shipBlocked,
  type Shipped,
  shipPlan,
  sliceFiles,
  type StackToolSetting,
  toolChoices,
  toolFor,
  type ToolSignals,
  unshipped,
  verdict
} from "./ship"
import { chunkHash } from "./stack"

const id = ChunkId.make
const approved: ChunkReview = { _tag: "Approved" }
const unreviewed: ChunkReview = { _tag: "Unreviewed" }

const planChunks = [
  { id: id("write-batch"), num: 1 },
  { id: id("commit-draft"), num: 2 },
  { id: id("retry-commit"), num: 3 },
  { id: id("writer-commits"), num: 4 },
  { id: id("drop-legacy"), num: 5 }
]

const ids = (...nums: ReadonlyArray<number>) => nums.map((num) => planChunks[num - 1]!.id)

describe("approvedPrefix (what Ship counts): chunks 01..k all approved, no gap", () => {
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
      assert.deepStrictEqual(approvedPrefix(chunks).map((chunk) => chunk.id), ids(...expected))
    })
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

const shipped = (n: number, chunk: string): Shipped => ({
  id: ShipId.make(`sh-${n}`),
  number: number(1289 + n),
  url: `https://github.invalid/pull/${1289 + n}`,
  head: `feature-${n}`,
  chunk: id(chunk)
})

const pushed = (n: number, onto: string, hashes: Record<string, string>, commit = `c${n}`): Pushed => ({
  id: PushId.make(`p-${n}-${commit}`),
  pr: ShipId.make(`sh-${n}`),
  commit: sha(commit),
  onto,
  on: sha(n === 1 || onto === "main" ? "base" : `c${n - 1}`),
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
  readonly base?: CommitSha
  readonly github?: ReadonlyMap<PrNumber, Fetched>
}) =>
  prViews({
    shipped: input.shipped,
    pushes: input.pushes,
    described: [],
    chunks: input.chunks ?? current,
    base: input.base ?? sha("base"),
    baseRef: "origin/main",
    github: input.github ?? new Map()
  }).map((pr) => pr.next)

const none: NextStep = { _tag: "None" }
const push: NextStep = { _tag: "Push" }

describe("prViews: what each PR needs next (S-21, S-22)", () => {
  const two = [shipped(1, "a"), shipped(2, "b")]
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
    ["#1290 already sits on the newer base, #1291 still on #1290's old commit", {
      shipped: two,
      pushes: [...upToDate, { ...pushed(1, "main", { a: "a1" }, "c1b"), on: sha("newer") }],
      base: sha("newer")
    }, [none, push]],
    ["#1291 moved but #1292 still sits on its old commit: push #1292", {
      shipped: [...two, shipped(3, "c")],
      pushes: [...upToDate, pushed(3, "feature-2", { c: "c1" }), pushed(2, "feature-1", { b: "b1" }, "c2b")]
    }, [none, none, push]],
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
    ["#1290 closed, its chunk shipped again in #1291 off main: no retarget onto the closed branch", {
      shipped: [shipped(1, "a"), shipped(2, "a")],
      pushes: [pushed(1, "main", { a: "a1" }), pushed(2, "main", { a: "a1" })],
      github: fetched([[1290, { state: "closed" }]])
    }, [none, none]],
    ["merged PRs need nothing", {
      shipped: [shipped(1, "a")],
      pushes: [pushed(1, "main", { a: "a0" })],
      github: fetched([[1290, { state: "merged" }]])
    }, [none]]
  ]
  for (const [name, input, expected] of cases) {
    it(name, () => assert.deepStrictEqual(nextSteps(input), expected))
  }

  it("each PR holds its own chunk, and says why its status is unknown", () => {
    const views = prViews({
      shipped: [shipped(1, "a")],
      pushes: [pushed(1, "main", { a: "a1" })],
      described: [],
      chunks: current,
      base: sha("base"),
      baseRef: "main",
      github: new Map([[number(1290), { pr: null, unreachable: "gh: could not resolve host" }]])
    })
    assert.deepStrictEqual(views.map((pr) => [pr.chunk, pr.status, pr.unreachable]), [
      [id("a"), null, "gh: could not resolve host"]
    ])
  })
})

const prView = (n: number, chunk: string, status: PrStatus | null, next: NextStep = none): PrView => ({
  number: number(1289 + n),
  url: "",
  head: `feature-${n}`,
  commit: sha(`c${n}`),
  chunk: id(chunk),
  status,
  unreachable: null,
  next,
  described: false
})

describe("rebuildFrom (Push and Restack: one commit per PR, the PR and every open PR above it)", () => {
  const merged: PrStatus = { _tag: "Merged" }
  const closed: PrStatus = { _tag: "Closed" }
  const draft: PrStatus = { _tag: "Draft" }
  const level = (n: number, chunk: string, below: ReadonlyArray<string>) => ({
    number: number(1289 + n),
    branch: `feature-${n}`,
    chunk: id(chunk),
    below: below.map((chunk) => id(chunk)),
    lease: sha(`c${n}`)
  })
  const four = [prView(1, "a", draft), prView(2, "b", draft), prView(3, "c", draft), prView(4, "d", draft)]
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<PrView>, number, string, ReturnType<typeof rebuildFrom>]> = [
    ["01 changed: all four, the bottom on the base", four, 1290, "main", {
      on: null,
      levels: [level(1, "a", []), level(2, "b", ["a"]), level(3, "c", ["a", "b"]), level(4, "d", ["a", "b", "c"])]
    }],
    ["03 changed: 03 on #1291's last commit, and 04", four, 1292, "feature-2", {
      on: prView(2, "b", draft),
      levels: [level(3, "c", ["a", "b"]), level(4, "d", ["a", "b", "c"])]
    }],
    ["#1290 merged: restack #1291 onto main, keeping 01 below it", [prView(1, "a", merged), ...four.slice(1)], 1291, "main", {
      on: null,
      levels: [level(2, "b", ["a"]), level(3, "c", ["a", "b"]), level(4, "d", ["a", "b", "c"])]
    }],
    ["a PR above that merged or closed is left alone", [...four.slice(0, 2), prView(3, "c", merged), prView(4, "d", closed)], 1290, "main", {
      on: null,
      levels: [level(1, "a", []), level(2, "b", ["a"])]
    }],
    ["a closed PR below drops its chunk", [prView(1, "a", closed), prView(2, "b", draft)], 1291, "main", {
      on: null,
      levels: [level(2, "b", [])]
    }],
    ["a PR still on a closed PR keeps its chunk and sits on it", [prView(1, "a", closed), prView(2, "b", draft)], 1291, "feature-1", {
      on: prView(1, "a", closed),
      levels: [level(2, "b", ["a"])]
    }],
    ["an unknown PR rebuilds nothing", four, 999, "main", { on: null, levels: [] }]
  ]
  for (const [name, prs, pressed, onto, expected] of cases) {
    it(name, () => assert.deepStrictEqual(rebuildFrom(prs, number(pressed), onto), expected))
  }
})

describe("nextStepLabel (the Push or Restack button names the chunks rebuildFrom rebuilds)", () => {
  const draft: PrStatus = { _tag: "Draft" }
  const merged: PrStatus = { _tag: "Merged" }
  const closed: PrStatus = { _tag: "Closed" }
  const push: NextStep = { _tag: "Push" }
  const restack: NextStep = { _tag: "Retarget", onto: "main" }
  const chunks = ["a", "b", "c", "d"].map((chunk, index) => ({ id: id(chunk), num: index + 1 }))
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<PrView>, number, string]> = [
    ["the top PR alone", [prView(1, "a", draft), prView(2, "b", draft), prView(3, "c", draft), prView(4, "d", draft, push)], 1293, "Push 04"],
    ["a PR and the open PRs above it", [prView(1, "a", draft), prView(2, "b", draft, push), prView(3, "c", draft), prView(4, "d", draft)], 1291, "Push 02–04"],
    ["a merged or closed PR above is left out", [prView(1, "a", draft, push), prView(2, "b", draft), prView(3, "c", merged), prView(4, "d", closed)], 1290, "Push 01–02"],
    ["a gap shows as a gap", [prView(1, "a", draft, push), prView(2, "b", closed), prView(3, "c", draft)], 1290, "Push 01, 03"],
    ["Restack names its chunks the same way", [prView(1, "a", merged), prView(2, "b", draft, restack), prView(3, "c", draft)], 1291, "Restack 02–03"],
    ["a PR whose chunk left the plan falls back to its number", [prView(1, "gone", draft, push)], 1290, "Push #1290"]
  ]
  for (const [name, prs, pressed, label] of cases) {
    it(name, () => {
      const pr = prs.find((candidate) => candidate.number === number(pressed))!
      assert.strictEqual(nextStepLabel(chunks, prs, pr), label)
    })
  }

  it("lists the same chunks rebuildFrom rebuilds, in sidebar order", () => {
    const prs = [prView(1, "a", merged), prView(2, "c", draft, restack), prView(3, "b", draft), prView(4, "d", closed)]
    const rebuilt = rebuildFrom(prs, number(1291), "main").levels.map((level) => level.chunk)
    assert.deepStrictEqual(rebuiltChunks(chunks, prs, number(1291)).map((chunk) => chunk.id), [id("b"), id("c")])
    assert.deepStrictEqual(rebuilt, [id("c"), id("b")])
  })
})

describe("verdict (S-19, section 13)", () => {
  const merged: PrStatus = { _tag: "Merged" }
  const closed: PrStatus = { _tag: "Closed" }
  const draft: PrStatus = { _tag: "Draft" }
  const each = (status: PrStatus | null) => [prView(1, "a", status), prView(2, "b", status), prView(3, "c", status)]
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<PrView>, ReturnType<typeof verdict>]> = [
    ["no PR", [], { _tag: "Open" }],
    ["one chunk, merged", [prView(1, "a", merged)], { _tag: "Locked", reason: "#1290 merged" }],
    ["one chunk, closed", [prView(1, "a", closed)], { _tag: "Locked", reason: "#1290 closed" }],
    ["the bottom merged, the rest still on the stack", [prView(1, "a", merged)], { _tag: "Open" }],
    ["the bottom merged, the rest in open PRs", [prView(1, "a", merged), prView(2, "b", draft), prView(3, "c", draft)], {
      _tag: "Open"
    }],
    ["every chunk merged", each(merged), { _tag: "Locked", reason: "3 PRs merged" }],
    ["merged or closed", [prView(1, "a", merged), prView(2, "b", closed), prView(3, "c", merged)], {
      _tag: "Locked",
      reason: "3 PRs merged or closed"
    }],
    ["status not known yet", each(null), { _tag: "Open" }],
    ["closed, then shipped again in an open PR", [...each(closed), prView(4, "a", draft)], { _tag: "Open" }]
  ]
  for (const [name, prs, expected] of cases) {
    const chunks = name.startsWith("one chunk") ? current.slice(0, 1) : current
    it(name, () => assert.deepStrictEqual(verdict(prs, chunks), expected))
  }
})

describe("unshipped", () => {
  const merged: PrStatus = { _tag: "Merged" }
  const closed: PrStatus = { _tag: "Closed" }
  const draft: PrStatus = { _tag: "Draft" }
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<PrView>, ReadonlyArray<string>]> = [
    ["no PR", [], ["a", "b", "c"]],
    ["in an open PR", [prView(1, "a", draft)], ["b", "c"]],
    ["in a merged PR", [prView(1, "a", merged)], ["b", "c"]],
    ["in a closed PR: free to ship again", [prView(1, "a", closed), prView(2, "b", closed)], ["a", "b", "c"]],
    ["closed, then shipped again", [prView(1, "a", closed), prView(2, "b", closed), prView(3, "a", draft)], ["b", "c"]],
    ["status not known yet", [prView(1, "a", null)], ["b", "c"]]
  ]
  for (const [name, prs, expected] of cases) {
    it(name, () => assert.deepStrictEqual(unshipped(current, prs).map((chunk) => chunk.id), expected.map((chunk) => id(chunk))))
  }
})

describe("parseTemplate (the branch name template is parsed once)", () => {
  const cases: ReadonlyArray<readonly [string, string, string | null]> = [
    ["the default", "{chunk}", null],
    ["every field, with the ticket typed in", "LIN-482/{n}-{chunk}", null],
    ["only the number", "stack/{n}", null],
    ["plain text names one branch for every PR", "release", "Use {chunk} or {n}, so each PR gets its own branch"],
    ["empty", "", "Write a branch name template"],
    ["only spaces", "  ", "Write a branch name template"],
    ["a field that is gone", "{branch}-{chunk}", "{branch} is not a field: use {chunk} or {n}"],
    ["an unknown field", "{chunk}-{title}", "{title} is not a field: use {chunk} or {n}"],
    ["an empty field", "{}-{chunk}", "{} is not a field: use {chunk} or {n}"],
    ["an unclosed brace", "{n-{chunk}", "Close every { with a }"],
    ["a stray closing brace", "{chunk}}", "Close every { with a }"]
  ]
  for (const [name, text, problem] of cases) {
    it(name, () => {
      const parsed = parseTemplate(text)
      assert.deepStrictEqual(Result.isSuccess(parsed) ? null : parsed.failure, problem)
    })
  }
})

describe("isBranchName (what git check-ref-format accepts as a branch)", () => {
  const cases: ReadonlyArray<readonly [string, boolean]> = [
    ["LIN-482-write-batch", true],
    ["colin/LIN-482/01-write-batch", true],
    ["", false],
    ["@", false],
    ["-write-batch", false],
    ["write batch", false],
    ["write..batch", false],
    ["write-batch.", false],
    ["write-batch.lock", false],
    ["feature/.hidden", false],
    ["feature//batch", false],
    ["feature/", false],
    ["/feature", false],
    ["ask?", false],
    ["star*", false],
    ["caret^", false],
    ["colon:", false],
    ["tilde~", false],
    ["bracket[", false],
    ["back\\slash", false],
    ["at@{1}", false],
    ["tab\tname", false]
  ]
  for (const [name, expected] of cases) {
    it(`${JSON.stringify(name)} ${expected ? "is" : "is not"} a branch`, () => assert.strictEqual(isBranchName(name), expected))
  }
})

describe("branchNames (one branch per chunk, from the template)", () => {
  const chunks = [{ id: id("write-batch"), num: 1 }, { id: id("commit-draft"), num: 2 }]
  const named = (template: string, branch = "LIN-482-frames", taken: ReadonlyArray<string> = [], shipping = chunks) => {
    const prs = taken.map((head) => ({ head }))
    const names = branchNames(BranchTemplate.make(template), { branch, baseRef: "origin/main", prs, chunks: shipping })
    return Result.isSuccess(names) ? names.success : names.failure
  }
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<string> | string, ReadonlyArray<string> | string]> = [
    ["the default: the chunk id", named("{chunk}"), ["write-batch", "commit-draft"]],
    ["the ticket typed in front", named("LIN-482-{chunk}"), ["LIN-482-write-batch", "LIN-482-commit-draft"]],
    ["chunk numbers, two digits", named("stack/{n}"), ["stack/01", "stack/02"]],
    ["a per-file chunk id becomes a slug", named("{chunk}", "feature", [], [{ id: id("file:src/Frame Writer.ts"), num: 1 }]), [
      "file-src-frame-writer-ts"
    ]],
    ["nothing to ship names nothing", named("{chunk}", "frames", [], []), []],
    ["an invalid ref", named("{chunk}..{n}"), "write-batch..01 is not a valid branch name"],
    ["a space", named("LIN-482 {chunk}"), "LIN-482 write-batch is not a valid branch name"],
    ["two chunk ids, one slug", named("{chunk}", "frames", [], [{ id: id("a.b"), num: 1 }, { id: id("a-b"), num: 2 }]), "Two PRs would both use a-b"],
    ["the branch you are on", named("{chunk}", "write-batch", [], [chunks[0]!]), "write-batch is the branch you are on"],
    ["on the branch of a closed PR: the next free name", named("{chunk}", "write-batch", ["write-batch"], [chunks[0]!]), ["write-batch-2"]],
    ["the base branch", named("{chunk}", "LIN-482-frames", [], [{ id: id("main"), num: 1 }]), "main is the base branch"],
    ["the name is taken by a closed PR: the next free one", named("{chunk}", "frames", ["write-batch"]), [
      "write-batch-2",
      "commit-draft"
    ]],
    ["taken twice", named("{chunk}", "frames", ["write-batch", "write-batch-2"]), ["write-batch-3", "commit-draft"]],
    ["a suffix never lands on a name the next row uses", named("{chunk}", "frames", ["a"], [
      { id: id("a"), num: 1 },
      { id: id("a-2"), num: 2 }
    ]), ["a-2", "a-2-2"]]
  ]
  for (const [name, actual, expected] of cases) {
    it(name, () => assert.deepStrictEqual(actual, expected))
  }
})

describe("shipPlan (what ships next, and the PR each chunk's PR sits on)", () => {
  const chunks = (...approvedNums: ReadonlyArray<number>) =>
    planChunks.map((chunk) => ({ ...chunk, review: approvedNums.includes(chunk.num) ? approved : unreviewed }))
  const planned = (approvedNums: ReadonlyArray<number>, prs: ReadonlyArray<PrView> = []) => {
    const input = { branch: "feature", baseRef: "origin/main", chunks: chunks(...approvedNums), prs }
    const plan = shipPlan(input)
    const branches = branchNames(BranchTemplate.make("feature-{chunk}"), { ...input, chunks: plan.shipping })
    return {
      shipping: plan.shipping.map((chunk) => chunk.num),
      branches: Result.getOrThrow(branches).map(String),
      bottom: [plan.bottom.branch, plan.bottom.num],
      later: plan.later.map((chunk) => chunk.num)
    }
  }
  const draft: PrStatus = { _tag: "Draft" }
  const pr = (n: number, chunk: string, status: PrStatus | null) => ({ ...prView(n, chunk, status), head: `feature-${chunk}` })
  const cases: ReadonlyArray<readonly [string, ReturnType<typeof planned>, ReturnType<typeof planned>]> = [
    ["01-03 and 05 approved: 01-03 ship, 01 on main", planned([1, 2, 3, 5]), {
      shipping: [1, 2, 3],
      branches: ["feature-write-batch", "feature-commit-draft", "feature-retry-commit"],
      bottom: ["main", null],
      later: [4, 5]
    }],
    ["01 not approved: nothing ships", planned([2, 3]), { shipping: [], branches: [], bottom: ["main", null], later: [1, 2, 3, 4, 5] }],
    ["every chunk approved", planned([1, 2, 3, 4, 5]), {
      shipping: [1, 2, 3, 4, 5],
      branches: [
        "feature-write-batch",
        "feature-commit-draft",
        "feature-retry-commit",
        "feature-writer-commits",
        "feature-drop-legacy"
      ],
      bottom: ["main", null],
      later: []
    }],
    ["01-03 shipped, 04 approved: 04-05 on top of 03's PR", planned([1, 2, 3, 4, 5], [
      pr(1, "write-batch", draft),
      pr(2, "commit-draft", draft),
      pr(3, "retry-commit", draft)
    ]), {
      shipping: [4, 5],
      branches: ["feature-writer-commits", "feature-drop-legacy"],
      bottom: ["feature-retry-commit", 3],
      later: []
    }],
    ["the PR below merged: on main", planned([1, 2], [pr(1, "write-batch", { _tag: "Merged" })]), {
      shipping: [2],
      branches: ["feature-commit-draft"],
      bottom: ["main", null],
      later: [3, 4, 5]
    }],
    ["01's PR closed: 01 ships again on a new branch", planned([1], [pr(1, "write-batch", { _tag: "Closed" })]), {
      shipping: [1],
      branches: ["feature-write-batch-2"],
      bottom: ["main", null],
      later: [2, 3, 4, 5]
    }],
    ["a shipped chunk no longer approved ends what ships", planned([2, 3], [pr(1, "write-batch", draft)]), {
      shipping: [],
      branches: [],
      bottom: ["feature-write-batch", 1],
      later: [2, 3, 4, 5]
    }]
  ]
  for (const [name, actual, expected] of cases) {
    it(name, () => assert.deepStrictEqual(actual, expected))
  }
})

describe("prText (each PR's title and body come from its chunk)", () => {
  it("a planned chunk: its title and summary", () => {
    assert.deepStrictEqual(prText({ title: "Queue frames", summary: "Adds `WriteBatch`.\nNothing uses it yet.", files: [] }), {
      title: "Queue frames",
      body: "Adds `WriteBatch`.\nNothing uses it yet."
    })
  })

  it("a per-file chunk: a line naming its file", () => {
    assert.deepStrictEqual(prText({ title: "src/a.ts", summary: null, files: [{ path: "src/a.ts" }] }), {
      title: "src/a.ts",
      body: "Changes `src/a.ts`."
    })
  })
})

describe("parseTitleTemplate and prTitle (each PR's title from the title template)", () => {
  const cases: ReadonlyArray<readonly [string, string, string | ReadonlyArray<string>]> = [
    ["empty: the chunk's title", "", ["Queue frames", "Retry a commit"]],
    ["only spaces: the chunk's title", "  ", ["Queue frames", "Retry a commit"]],
    ["a ticket before the title", "WRK-2749: {title}", ["WRK-2749: Queue frames", "WRK-2749: Retry a commit"]],
    ["the title twice", "{title} ({title})", ["Queue frames (Queue frames)", "Retry a commit (Retry a commit)"]],
    ["plain text names every PR the same", "WRK-2749", ["WRK-2749", "WRK-2749"]],
    ["a branch field", "{chunk}: {title}", "{chunk} is not a field: use {title}"],
    ["an unclosed brace", "{title", "Close every { with a }"]
  ]
  for (const [name, text, expected] of cases) {
    it(name, () => {
      const titles = Result.map(
        parseTitleTemplate(text),
        (template) => ["Queue frames", "Retry a commit"].map((title) => prTitle(template, { title }))
      )
      assert.deepStrictEqual(Result.isSuccess(titles) ? titles.success : titles.failure, expected)
    })
  }
})

describe("PR descriptions: which PRs the agent is asked to describe, and when it can be asked", () => {
  it("prViews marks the PRs whose description the agent wrote", () => {
    const views = prViews({
      shipped: [shipped(1, "a"), shipped(2, "b")],
      pushes: [pushed(1, "main", { a: "a1" }), pushed(2, "feature-1", { b: "b1" })],
      described: [ShipId.make("sh-2")],
      chunks: current,
      base: sha("base"),
      baseRef: "main",
      github: new Map()
    })
    assert.deepStrictEqual(views.map((pr) => [pr.number, pr.described]), [[number(1290), false], [number(1291), true]])
  })

  it("asks only for open PRs with no description yet, each with its chunk's title, summary and files", () => {
    const chunks = [
      { id: id("a"), title: "Queue frames", summary: "Adds `WriteBatch`.", files: [{ path: FilePath.make("src/batch.ts") }] },
      { id: id("b"), title: "src/b.ts", summary: null, files: [{ path: FilePath.make("src/b.ts") }] },
      { id: id("c"), title: "Retry", summary: "Retries.", files: [] }
    ]
    const prs = [
      { ...prView(1, "a", { _tag: "Draft" }), described: false },
      { ...prView(2, "b", { _tag: "Published" }), described: false },
      { ...prView(3, "c", { _tag: "Draft" }), described: true },
      { ...prView(4, "a", { _tag: "Merged" }), described: false }
    ]
    assert.deepStrictEqual(prsToDescribe(prs, chunks), [
      { number: number(1290), branch: "feature-1", chunk: id("a"), title: "Queue frames", summary: "Adds `WriteBatch`.", files: [FilePath.make("src/batch.ts")] },
      { number: number(1291), branch: "feature-2", chunk: id("b"), title: "src/b.ts", summary: null, files: [FilePath.make("src/b.ts")] }
    ])
  })

  it("looks for the PR template where GitHub does, .github first", () => {
    assert.deepStrictEqual(prTemplatePaths, [
      ".github/pull_request_template.md",
      ".github/PULL_REQUEST_TEMPLATE.md",
      "pull_request_template.md",
      "PULL_REQUEST_TEMPLATE.md",
      "docs/pull_request_template.md",
      "docs/PULL_REQUEST_TEMPLATE.md"
    ])
  })
})

describe("shipBlocked", () => {
  const chunks = [{ id: id("a"), num: 1, review: approved }, { id: id("b"), num: 2, review: unreviewed }]
  const cases: ReadonlyArray<readonly [string, Parameters<typeof shipBlocked>[0], string | null]> = [
    ["an approved chunk to ship", { branch: "feature", prs: [], chunks }, null],
    ["detached HEAD", { branch: null, prs: [], chunks }, "Check out a branch to open a PR"],
    ["the first chunk left to ship is not approved", { branch: "feature", prs: [prView(1, "a", null)], chunks }, "Approve 02 first"],
    ["a later chunk approved does not count", { branch: "feature", prs: [], chunks: [chunks[1]!, { ...chunks[0]!, num: 3 }] }, "Approve 02 first"],
    ["nothing left to ship", { branch: "feature", prs: [prView(1, "a", null), prView(2, "b", null)], chunks }, "Nothing left to ship"],
    ["a shipped chunk no longer approved", {
      branch: "feature",
      prs: [prView(1, "a", null)],
      chunks: [{ ...chunks[0]!, review: unreviewed }, { ...chunks[1]!, review: approved }]
    }, "Approve 01 first"],
    ["a PR to push first", { branch: "feature", prs: [prView(1, "b", null, push)], chunks }, "Push #1290 first"],
    ["a PR to restack first", {
      branch: "feature",
      prs: [prView(1, "b", null, { _tag: "Retarget", onto: "main" })],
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

describe("toolChoices (what each stack tool needs, and what Auto picks)", () => {
  const all: ToolSignals = { gt: true, graphiteRepo: true, gh: true, ghStack: true, ghStackRepo: true }
  const none: ToolSignals = { gt: false, graphiteRepo: false, gh: false, ghStack: false, ghStackRepo: false }
  const choices = (signals: Partial<ToolSignals>) => {
    const { readiness, auto } = toolChoices({ ...none, gh: true, ...signals })
    const reason = (tool: keyof typeof readiness) => {
      const ready = readiness[tool]
      return ready._tag === "Ready" ? "ready" : ready.reason
    }
    return [reason("graphite"), reason("gh-stack"), reason("git"), auto]
  }
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<string>, ReadonlyArray<string>]> = [
    ["gh only: git + gh", choices({}), ["gt not installed", "gh stack extension not installed", "ready", "git"]],
    ["gt installed, repo not initialised", choices({ gt: true }), [
      "run `gt init` in this repo first",
      "gh stack extension not installed",
      "ready",
      "git"
    ]],
    ["a Graphite repo without gt", choices({ graphiteRepo: true }), ["gt not installed", "gh stack extension not installed", "ready", "git"]],
    ["a Graphite repo with gt: Auto picks Graphite", choices({ gt: true, graphiteRepo: true }), [
      "ready",
      "gh stack extension not installed",
      "ready",
      "graphite"
    ]],
    ["gh stack installed, not used here", choices({ ghStack: true }), ["gt not installed", "ready", "ready", "git"]],
    ["gh stack installed and used here", choices({ ghStack: true, ghStackRepo: true }), ["gt not installed", "ready", "ready", "gh-stack"]],
    ["gh stack metadata but no extension", choices({ ghStackRepo: true }), [
      "gt not installed",
      "gh stack extension not installed",
      "ready",
      "git"
    ]],
    ["both: Graphite wins", choices(all), ["ready", "ready", "ready", "graphite"]],
    ["no gh: nothing can open a PR", choices({ gh: false, gt: true, graphiteRepo: true, ghStack: true }), [
      "gh not installed",
      "gh not installed",
      "gh not installed",
      "git"
    ]]
  ]
  for (const [name, actual, expected] of cases) {
    it(name, () => assert.deepStrictEqual(actual, expected))
  }
})

describe("toolFor (the setting picks the tool; Auto follows detection)", () => {
  const choices = toolChoices({ gt: false, graphiteRepo: false, gh: true, ghStack: true, ghStackRepo: true })
  const cases: ReadonlyArray<readonly [StackToolSetting, string, string]> = [
    ["auto", "gh-stack", "Ready"],
    ["git", "git", "Ready"],
    ["graphite", "graphite", "Blocked"]
  ]
  for (const [setting, tool, readiness] of cases) {
    it(`${setting} uses ${tool}`, () => {
      const used = toolFor(setting, choices)
      assert.deepStrictEqual([used.tool, used.readiness._tag], [tool, readiness])
    })
  }
})

describe("graphiteLink (a PR Graphite opened links to Graphite's page)", () => {
  const cases: ReadonlyArray<readonly [string, string, string]> = [
    [
      "a GitHub PR",
      "https://github.com/acme/frames/pull/30218",
      "https://app.graphite.com/github/pr/acme/frames/30218"
    ],
    [
      "a link already on Graphite",
      "https://app.graphite.com/github/pr/acme/frames/30218",
      "https://app.graphite.com/github/pr/acme/frames/30218"
    ],
    ["a GitHub Enterprise host", "https://git.acme.dev/acme/frames/pull/7", "https://git.acme.dev/acme/frames/pull/7"],
    ["a page under the PR", "https://github.com/acme/frames/pull/7/files", "https://github.com/acme/frames/pull/7/files"]
  ]
  for (const [name, url, expected] of cases) {
    it(name, () => assert.strictEqual(graphiteLink(url), expected))
  }
})

describe("prSite (where a PR's link opens)", () => {
  it("names Graphite for a Graphite link", () =>
    assert.strictEqual(prSite("https://app.graphite.com/github/pr/acme/frames/30218"), "Graphite"))
  it("names GitHub for any other link", () => assert.strictEqual(prSite("https://github.com/acme/frames/pull/7"), "GitHub"))
})

describe("prCheckDue (GitHub is read at most once a minute)", () => {
  it("is due when GitHub was never read", () => assert.isTrue(prCheckDue(null, 0)))
  it("waits a minute after the last read", () =>
    assert.deepStrictEqual([prCheckDue(1_000, 1_000), prCheckDue(1_000, 60_999), prCheckDue(1_000, 61_000)], [false, false, true]))
})
