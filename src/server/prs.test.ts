import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Ref, Stream } from "effect"
import { HttpServer } from "effect/http"
import { HttpApiTest } from "effect/http-api"
import { TestClock } from "effect/testing"
import { Api, PrNotFound, ShipBlocked } from "../api/Api"
import { Added, type FileDiff, Modified } from "../domain/diff"
import { type ChunkId, CommitSha, EventId, FilePath, PrNumber, PushId, ShipId } from "../domain/ids"
import { BranchName, BranchTemplate, defaultShipSettings, type GitHubPr, PrActionFailed, type ShipSettings, TitleTemplate, toolChoices } from "../domain/ship"
import { type BranchMove, Git, type TestRepo } from "../services/git/Git"
import { type NewPr, type Retarget, StackTool } from "../services/stack-tool/StackTool"
import { Store } from "../services/store/Store"
import { ChangeState } from "./ChangeState"
import { Handlers } from "./handlers"

const added = (path: string, text = path): FileDiff =>
  Added.make({
    path: FilePath.make(path),
    hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, section: "", lines: [{ kind: "add", text }] }]
  })

const first: TestRepo = {
  head: CommitSha.make("one"),
  mergeBase: CommitSha.make("base"),
  branch: "feature",
  diff: { files: [added("a.ts"), added("b.ts"), added("c.ts")] }
}

const fixOfA = Modified.make({
  path: FilePath.make("a.ts"),
  hunks: [{
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
    section: "",
    lines: [{ kind: "del", text: "a.ts" }, { kind: "add", text: "a.ts!" }]
  }]
})

const second: TestRepo = {
  ...first,
  head: CommitSha.make("two"),
  diff: { files: [added("a.ts", "a.ts!"), added("b.ts"), added("c.ts")] },
  diffsSince: new Map([[first.head, { files: [fixOfA] }]])
}

interface Calls {
  readonly open: Array<NewPr>
  readonly push: Array<ReadonlyArray<BranchMove>>
  readonly retarget: Array<Retarget>
  readonly describe: Array<readonly [PrNumber, string]>
  readonly status: number
}

const pr = (number: number, overrides: Partial<GitHubPr> = {}): GitHubPr => ({
  number: PrNumber.make(number),
  state: "open",
  draft: true,
  decision: "none",
  comments: 0,
  ...overrides
})

interface GitHub {
  readonly calls: Ref.Ref<Calls>
  readonly prs: Ref.Ref<ReadonlyMap<number, GitHubPr>>
  readonly failing: Ref.Ref<string | null>
  readonly refusing: Ref.Ref<string | null>
}

const fakeStackTool = (github: GitHub) =>
  StackTool.layerTest({
    open: (opened) =>
      Effect.gen(function*() {
        const failing = yield* Ref.get(github.failing)
        if (failing !== null) return yield* new PrActionFailed({ action: "open", reason: failing })
        if ((yield* Ref.get(github.refusing)) === opened.branch) {
          return yield* new PrActionFailed({ action: "open", reason: `gh refused ${opened.branch}` })
        }
        const calls = yield* Ref.updateAndGet(github.calls, (calls) => ({ ...calls, open: [...calls.open, opened] }))
        const number = 1289 + calls.open.length
        yield* Ref.update(github.prs, (prs) => new Map([...prs, [number, pr(number)]]))
        return { number: PrNumber.make(number), url: `https://github.invalid/pull/${number}` }
      }),
    push: (moves) => Ref.update(github.calls, (calls) => ({ ...calls, push: [...calls.push, moves] })),
    retarget: (move) =>
      Effect.gen(function*() {
        const failing = yield* Ref.get(github.failing)
        if (failing !== null) return yield* new PrActionFailed({ action: "retarget", reason: failing })
        yield* Ref.update(github.calls, (calls) => ({ ...calls, retarget: [...calls.retarget, move] }))
      }),
    describe: (number, body) =>
      Effect.gen(function*() {
        const failing = yield* Ref.get(github.failing)
        if (failing !== null) return yield* new PrActionFailed({ action: "describe", reason: failing })
        yield* Ref.update(github.calls, (calls) => ({ ...calls, describe: [...calls.describe, [number, body] as const] }))
      }),
    status: (numbers) =>
      Effect.gen(function*() {
        const failing = yield* Ref.get(github.failing)
        yield* Ref.update(github.calls, (calls) => ({ ...calls, status: calls.status + 1 }))
        if (failing !== null) return yield* new PrActionFailed({ action: "status", reason: failing })
        const prs = yield* Ref.get(github.prs)
        return numbers.flatMap((number) => prs.get(number) ?? [])
      })
  })

const client = HttpApiTest.groups(Api, ["change", "prs", "session"])

const withRepo = <A, E, R>(effect: (repo: Ref.Ref<TestRepo>, github: GitHub) => Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    const repo = yield* Ref.make(first)
    const github: GitHub = {
      calls: yield* Ref.make<Calls>({ open: [], push: [], retarget: [], describe: [], status: 0 }),
      prs: yield* Ref.make<ReadonlyMap<number, GitHubPr>>(new Map()),
      failing: yield* Ref.make<string | null>(null),
      refusing: yield* Ref.make<string | null>(null)
    }
    const layer = Layer.mergeAll(
      Handlers.pipe(
        Layer.provide(ChangeState.layer({ baseRef: "origin/main" })),
        Layer.provide([Git.layerTest(repo), Store.layerMemory, fakeStackTool(github)])
      ),
      HttpServer.layerServices
    )
    return yield* effect(repo, github).pipe(Effect.provide(layer))
  })

const latestView = Effect.gen(function*() {
  const api = yield* client
  return yield* (yield* api.change.view()).pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
})

const change = (head: CommitSha) => Effect.map(latestView, (view) => ({ branch: view.branch, base: "origin/main", head }))

const approveFirst = Effect.fnUntraced(function*(head: CommitSha, count: number) {
  const api = yield* client
  const view = yield* latestView
  for (const chunk of view.chunks.slice(0, count)) {
    yield* api.change.approve({ payload: { change: yield* change(head), chunk: chunk.id, hash: chunk.hash } })
  }
  return view.chunks.map((chunk) => chunk.id)
})

const featureSettings: ShipSettings = { ...defaultShipSettings, branchTemplate: BranchTemplate.make("feature-{chunk}") }

const open = (id: string, chunks: ReadonlyArray<ChunkId>, head = first.head, settings = featureSettings) =>
  Effect.gen(function*() {
    const api = yield* client
    return yield* api.prs.open({
      payload: {
        change: yield* change(head),
        id: ShipId.make(id),
        chunks: chunks as [ChunkId, ...Array<ChunkId>],
        settings
      }
    })
  })

describe("PR handlers (S-20 to S-23)", () => {
  it.effect("opens one stacked PR per approved chunk, each titled and described from its chunk", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const [a, b] = yield* approveFirst(first.head, 2)
        const opened = yield* open("sh-1", [a!, b!])
        const again = yield* open("sh-1", [a!, b!])
        const view = yield* latestView

        assert.deepStrictEqual([opened, again], [
          [
            { number: PrNumber.make(1290), url: "https://github.invalid/pull/1290" },
            { number: PrNumber.make(1291), url: "https://github.invalid/pull/1291" }
          ],
          opened
        ])
        assert.deepStrictEqual((yield* Ref.get(github.calls)).open, [{
          branch: BranchName.make("feature-file-a-ts"),
          commit: CommitSha.make("commit-of-merged"),
          onto: "main",
          trunk: "main",
          title: "a.ts",
          body: "Changes `a.ts`.",
          below: []
        }, {
          branch: BranchName.make("feature-file-b-ts"),
          commit: CommitSha.make("commit-of-merged"),
          onto: "feature-file-a-ts",
          trunk: "main",
          title: "b.ts",
          body: "Changes `b.ts`.",
          below: [PrNumber.make(1290)]
        }])
        assert.deepStrictEqual(view.prs.map((pr) => [pr.number, pr.head, pr.chunk, pr.status, pr.next]), [
          [PrNumber.make(1290), "feature-file-a-ts", a!, { _tag: "Draft" }, { _tag: "None" }],
          [PrNumber.make(1291), "feature-file-b-ts", b!, { _tag: "Draft" }, { _tag: "None" }]
        ])
      })
    ))

  it.effect("fails halfway: what opened stays, and the retry opens only the rest", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const [a, b] = yield* approveFirst(first.head, 2)
        yield* Ref.set(github.refusing, "feature-file-b-ts")
        const failure = yield* Effect.flip(open("sh-1", [a!, b!]))
        const halfway = (yield* latestView).prs.map((pr) => pr.number)
        yield* Ref.set(github.refusing, null)
        const opened = yield* open("sh-1", [a!, b!])

        assert.deepStrictEqual([failure, halfway, opened.map((pr) => pr.number)], [
          new PrActionFailed({ action: "open", reason: "gh refused feature-file-b-ts" }),
          [PrNumber.make(1290)],
          [PrNumber.make(1290), PrNumber.make(1291)]
        ])
        assert.deepStrictEqual((yield* Ref.get(github.calls)).open.map((call) => call.branch), [
          "feature-file-a-ts",
          "feature-file-b-ts"
        ])
      })
    ))

  it.effect("refuses when nothing is approved, chunks that are not what ships next, or a stale head", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const ids = (yield* latestView).chunks.map((chunk) => chunk.id)
        const nothingApproved = yield* Effect.flip(open("sh-1", [ids[0]!]))
        yield* approveFirst(first.head, 1)
        const skipping = yield* Effect.flip(open("sh-2", [ids[1]!]))
        const tooMany = yield* Effect.flip(open("sh-3", [ids[0]!, ids[1]!]))
        const stale = yield* Effect.flip(open("sh-4", [ids[0]!], CommitSha.make("older")))

        assert.deepStrictEqual([nothingApproved._tag, skipping._tag, tooMany._tag, stale._tag], [
          "ShipBlocked",
          "BadSelection",
          "BadSelection",
          "ChangeMoved"
        ])
      })
    ))

  it.effect("GitHub unreachable: the action fails with the reason and nothing is stored (section 14)", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const [a] = yield* approveFirst(first.head, 1)
        yield* Ref.set(github.failing, "error connecting to api.github.com")
        const failure = yield* Effect.flip(open("sh-1", [a!]))

        assert.deepStrictEqual([failure, (yield* latestView).prs], [
          new PrActionFailed({ action: "open", reason: "error connecting to api.github.com" }),
          []
        ])
      })
    ))

  it.effect("chunks approved later ship on top of the last PR (S-22)", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const [a] = yield* approveFirst(first.head, 1)
        yield* open("sh-1", [a!])
        const [, b] = yield* approveFirst(first.head, 2)
        yield* open("sh-2", [b!])
        const [, call] = (yield* Ref.get(github.calls)).open

        assert.deepStrictEqual([call?.branch, call?.onto, call?.below], [
          "feature-file-b-ts",
          "feature-file-a-ts",
          [PrNumber.make(1290)]
        ])
      })
    ))

  it.effect("a shipped chunk changes: Push rebuilds its PR and every open PR above, pushed at once with a lease each (S-21)", () =>
    withRepo((repo, github) =>
      Effect.gen(function*() {
        const api = yield* client
        const [a, b] = yield* approveFirst(first.head, 2)
        yield* open("sh-1", [a!])
        yield* open("sh-2", [b!])
        yield* Ref.update(repo, (current) => ({ ...second, branch: current.branch }))
        yield* TestClock.adjust("1 second")
        const behind = (yield* latestView).prs.map((pr) => pr.next)
        const write = { change: yield* change(second.head), id: PushId.make("push-1") }
        yield* api.prs.push({ params: { number: PrNumber.make(1290) }, payload: write })
        yield* api.prs.push({ params: { number: PrNumber.make(1290) }, payload: write })
        const built = CommitSha.make("commit-of-merged")

        assert.deepStrictEqual([behind, (yield* Ref.get(github.calls)).push, (yield* latestView).prs.map((pr) => pr.next)], [
          [{ _tag: "Push" }, { _tag: "None" }],
          [[
            { branch: "feature-file-a-ts", commit: built, lease: built },
            { branch: "feature-file-b-ts", commit: built, lease: built }
          ]],
          [{ _tag: "None" }, { _tag: "None" }]
        ])
      })
    ))

  it.effect("the lower PR merges: Restack rebuilds the upper one on main, pushes it and retargets it (S-22)", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const api = yield* client
        const [a, b] = yield* approveFirst(first.head, 2)
        yield* open("sh-1", [a!])
        yield* open("sh-2", [b!])
        yield* Ref.update(github.prs, (prs) => new Map([...prs, [1290, pr(1290, { state: "merged" })]]))
        yield* api.prs.refresh()
        const next = (yield* latestView).prs.map((pr) => pr.next)
        yield* api.prs.retarget({
          params: { number: PrNumber.make(1291) },
          payload: { change: yield* change(first.head), id: PushId.make("restack-1") }
        })
        const { push, retarget } = yield* Ref.get(github.calls)
        const built = CommitSha.make("commit-of-merged")

        assert.deepStrictEqual([next, push, retarget, (yield* latestView).prs[1]?.next], [
          [{ _tag: "None" }, { _tag: "Retarget", onto: "main" }],
          [[{ branch: "feature-file-b-ts", commit: built, lease: built }]],
          [{ number: PrNumber.make(1291), branch: "feature-file-b-ts", onto: "main" }],
          { _tag: "None" }
        ])
      })
    ))

  it.effect("Restack pushed but GitHub refused the retarget: the push counts, and Restack stays to retarget again", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const api = yield* client
        const [a, b] = yield* approveFirst(first.head, 2)
        yield* open("sh-1", [a!])
        yield* open("sh-2", [b!])
        yield* Ref.update(github.prs, (prs) => new Map([...prs, [1290, pr(1290, { state: "merged" })]]))
        yield* api.prs.refresh()
        yield* Ref.set(github.failing, "gh: could not resolve host")
        const failure = yield* Effect.flip(api.prs.retarget({
          params: { number: PrNumber.make(1291) },
          payload: { change: yield* change(first.head), id: PushId.make("restack-1") }
        }))
        yield* Ref.set(github.failing, null)
        const after = (yield* latestView).prs[1]?.next
        yield* api.prs.retarget({
          params: { number: PrNumber.make(1291) },
          payload: { change: yield* change(first.head), id: PushId.make("restack-2") }
        })
        const { push, retarget } = yield* Ref.get(github.calls)

        assert.deepStrictEqual([failure, after, push.length, retarget.length, (yield* latestView).prs[1]?.next], [
          new PrActionFailed({
            action: "retarget",
            reason: "Pushed, but #1291 still points at feature-file-a-ts: gh: could not resolve host"
          }),
          { _tag: "Retarget", onto: "main" },
          2,
          1,
          { _tag: "None" }
        ])
      })
    ))

  it.effect("a PR closed without merge frees its chunk: it ships again on a new branch off the base", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const api = yield* client
        const [a] = yield* approveFirst(first.head, 1)
        yield* open("sh-1", [a!])
        yield* Ref.update(github.prs, (prs) => new Map([...prs, [1290, pr(1290, { state: "closed" })]]))
        yield* api.prs.refresh()
        yield* open("sh-2", [a!])
        const [, call] = (yield* Ref.get(github.calls)).open
        const view = yield* latestView

        assert.deepStrictEqual([call?.branch, call?.onto, call?.below], ["feature-file-a-ts-2", "main", []])
        assert.deepStrictEqual(view.prs.map((pr) => [pr.number, pr.status?._tag, pr.next._tag]), [
          [PrNumber.make(1290), "Closed", "None"],
          [PrNumber.make(1291), "Draft", "None"]
        ])
        assert.deepStrictEqual(view.verdict, { _tag: "Open" })
      })
    ))

  it.effect("a merged PR keeps its chunks", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const api = yield* client
        const [a] = yield* approveFirst(first.head, 1)
        yield* open("sh-1", [a!])
        yield* Ref.update(github.prs, (prs) => new Map([...prs, [1290, pr(1290, { state: "merged" })]]))
        yield* api.prs.refresh()
        const again = yield* Effect.flip(open("sh-2", [a!]))

        assert.strictEqual(again._tag, "ShipBlocked")
      })
    ))

  it.effect("every chunk's PR merged: the review turns read-only (S-19)", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const api = yield* client
        const ids = yield* approveFirst(first.head, 3)
        yield* open("sh-1", ids)
        yield* Ref.update(github.prs, (prs) =>
          new Map([...prs, ...[1290, 1291, 1292].map((number) => [number, pr(number, { state: "merged" })] as const)])
        )
        yield* api.prs.refresh()
        const [a] = (yield* latestView).chunks
        const unapprove = yield* Effect.flip(api.change.unapprove({ payload: { change: yield* change(first.head), chunk: a!.id } }))

        assert.deepStrictEqual([(yield* latestView).verdict, unapprove._tag], [
          { _tag: "Locked", reason: "3 PRs merged" },
          "ReviewLocked"
        ])
      })
    ))

  it.effect("keeps the last status and says why when GitHub can't be read", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const api = yield* client
        const [a] = yield* approveFirst(first.head, 1)
        yield* open("sh-1", [a!])
        yield* Ref.set(github.failing, "error connecting to api.github.com")
        yield* api.prs.refresh()
        const [shown] = (yield* latestView).prs

        assert.deepStrictEqual([shown?.status, shown?.unreachable], [{ _tag: "Draft" }, "error connecting to api.github.com"])
      })
    ))

  it.effect("checks GitHub every minute only while a page watches the change", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const api = yield* client
        const [a] = yield* approveFirst(first.head, 1)
        yield* open("sh-1", [a!])
        yield* Ref.update(github.prs, (prs) => new Map([...prs, [1290, pr(1290, { draft: false })]]))
        yield* TestClock.adjust("60 seconds")
        const unwatched = (yield* latestView).prs[0]?.status
        yield* (yield* api.change.view()).pipe(Stream.runDrain, Effect.forkScoped)
        yield* TestClock.adjust("60 seconds")

        assert.deepStrictEqual([unwatched, (yield* latestView).prs[0]?.status], [{ _tag: "Draft" }, { _tag: "Published" }])
      }).pipe(Effect.scoped)
    ))

  it.effect("reads GitHub when a page opens, at most once a minute, without holding the page's request", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const api = yield* client
        const [a] = yield* approveFirst(first.head, 1)
        yield* open("sh-1", [a!])
        const statusReads = Effect.map(Ref.get(github.calls), (calls) => calls.status)
        const settled = Effect.repeat(Effect.yieldNow, { times: 20 })
        const afterShip = yield* statusReads
        yield* latestView
        yield* settled
        const pageWithinMinute = yield* statusReads
        yield* Ref.update(github.prs, (prs) => new Map([...prs, [1290, pr(1290, { draft: false })]]))
        yield* TestClock.adjust("60 seconds")
        const published = yield* (yield* api.change.view()).pipe(
          Stream.filter((view) => view.prs[0]?.status?._tag === "Published"),
          Stream.runHead
        )
        const pageAfterMinute = yield* statusReads
        yield* latestView
        yield* settled

        assert.deepStrictEqual(
          [afterShip, pageWithinMinute, published._tag, pageAfterMinute, yield* statusReads],
          [1, 1, "Some", 2, 2]
        )
      })
    ))

  it.effect("names each PR's branch and title from the templates it ships with, and keeps those settings", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const api = yield* client
        const [a, b] = yield* approveFirst(first.head, 2)
        const settings: ShipSettings = {
          tool: "git",
          branchTemplate: BranchTemplate.make("stack/{n}-{chunk}"),
          titleTemplate: TitleTemplate.make("WRK-2749: {title}"),
          instructions: "Lead with why."
        }
        yield* open("sh-1", [a!, b!], first.head, settings)

        assert.deepStrictEqual(
          [
            (yield* Ref.get(github.calls)).open.map((call) => [call.branch, call.onto, call.title]),
            (yield* api.prs.shipSettings()).settings
          ],
          [[
            ["stack/01-file-a-ts", "main", "WRK-2749: a.ts"],
            ["stack/02-file-b-ts", "stack/01-file-a-ts", "WRK-2749: b.ts"]
          ], settings]
        )
      })
    ))

  it.effect("refuses a template that names no branch, or a tool that can't run, and opens nothing", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const [a] = yield* approveFirst(first.head, 1)
        const invalid = yield* Effect.flip(
          open("sh-1", [a!], first.head, { ...defaultShipSettings, branchTemplate: BranchTemplate.make("{chunk}..x") })
        )
        const noGt = yield* Effect.flip(open("sh-2", [a!], first.head, { ...defaultShipSettings, tool: "graphite" }))

        assert.deepStrictEqual([invalid, noGt, (yield* Ref.get(github.calls)).open], [
          new ShipBlocked({ reason: "file-a-ts..x is not a valid branch name" }),
          new ShipBlocked({ reason: "gt not installed" }),
          []
        ])
      })
    ))

  it.effect("sets the stack tool and says what each tool needs", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const before = yield* api.prs.shipSettings()
        const after = yield* api.prs.setStackTool({ payload: { tool: "gh-stack" } })
        const choices = toolChoices({ gt: false, graphiteRepo: false, gh: true, ghStack: false, ghStackRepo: false })

        assert.deepStrictEqual([before, after], [
          { settings: defaultShipSettings, ...choices },
          { settings: { ...defaultShipSettings, tool: "gh-stack" }, ...choices }
        ])
      })
    ))
})

const withSession = Effect.gen(function*() {
  const api = yield* client
  const { branch } = yield* latestView
  return yield* api.session.open({ payload: { change: { branch, base: "origin/main" }, agent: "Claude Code" } })
})

const agentHears = Effect.gen(function*() {
  const api = yield* client
  const { branch } = yield* latestView
  return (yield* api.session.wait({ payload: { change: { branch, base: "origin/main" }, timeout: 1 } })).events
})

const prRepo: TestRepo = { ...first, files: new Map([[FilePath.make(".github/pull_request_template.md"), "## Why\n\n## How to test\n"]]) }

describe("PR descriptions written by the agent", () => {
  it.effect("asks the agent, still connected after every chunk is approved, to describe each PR it opens, with the instructions and the repo's PR template", () =>
    withRepo((repo) =>
      Effect.gen(function*() {
        yield* Ref.set(repo, prRepo)
        const { session } = yield* withSession
        const [a, b] = yield* approveFirst(first.head, 3)
        yield* open("sh-1", [a!, b!], first.head, { ...featureSettings, instructions: "Lead with why." })

        assert.deepStrictEqual(yield* agentHears, [{
          type: "describe_prs",
          id: EventId.make("sh-1-describe"),
          session,
          instructions: "Lead with why.",
          template: "## Why\n\n## How to test\n",
          prs: [
            { number: PrNumber.make(1290), branch: "feature-file-a-ts", chunk: a!, title: "a.ts", summary: null, files: [FilePath.make("a.ts")] },
            { number: PrNumber.make(1291), branch: "feature-file-b-ts", chunk: b!, title: "b.ts", summary: null, files: [FilePath.make("b.ts")] }
          ]
        }])
      })
    ))

  it.effect("an agent offline at Ship (its wait was cut) gets the ask queued, and hears it on its next wait", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const { session } = yield* withSession
        const [a] = yield* approveFirst(first.head, 1)
        yield* open("sh-1", [a!])
        const atShip = (yield* api.session.status()).session?.status
        const heard = yield* agentHears
        const afterWait = (yield* api.session.status()).session?.status

        assert.deepStrictEqual(
          [atShip, heard.map((event) => [event.type, event.id, event.session]), afterWait?._tag],
          [{ _tag: "Offline", queued: 1 }, [["describe_prs", "sh-1-describe", session]], "Working"]
        )
      })
    ))

  it.effect("asks nothing when no session exists at Ship: a session opened later has nothing queued", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const api = yield* client
        const [a] = yield* approveFirst(first.head, 1)
        yield* open("sh-1", [a!])
        yield* withSession
        const view = yield* latestView
        yield* api.session.describe({
          params: { number: PrNumber.make(1290) },
          payload: { change: { branch: view.branch, base: "origin/main" }, body: "Why: a." }
        })

        assert.deepStrictEqual(
          [
            (yield* api.session.status()).session?.status,
            (yield* Ref.get(github.calls)).describe,
            (yield* latestView).prs.map((pr) => [pr.number, pr.described])
          ],
          [{ _tag: "Offline", queued: 0 }, [[PrNumber.make(1290), "Why: a."]], [[PrNumber.make(1290), true]]]
        )
      })
    ))

  it.effect("writing a description: an unknown PR is refused, and a gh failure says why and marks nothing", () =>
    withRepo((_, github) =>
      Effect.gen(function*() {
        const api = yield* client
        const [a] = yield* approveFirst(first.head, 1)
        yield* open("sh-1", [a!])
        const view = yield* latestView
        const at = { branch: view.branch, base: "origin/main" }
        const unknown = yield* Effect.flip(api.session.describe({ params: { number: PrNumber.make(7) }, payload: { change: at, body: "x" } }))
        yield* Ref.set(github.failing, "gh: Not Found")
        const refused = yield* Effect.flip(
          api.session.describe({ params: { number: PrNumber.make(1290) }, payload: { change: at, body: "x" } })
        )
        yield* Ref.set(github.failing, null)

        assert.deepStrictEqual([unknown, refused, (yield* latestView).prs.map((pr) => pr.described)], [
          new PrNotFound({ number: PrNumber.make(7) }),
          new PrActionFailed({ action: "describe", reason: "gh: Not Found" }),
          [false]
        ])
      })
    ))
})
