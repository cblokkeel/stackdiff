import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommitSha, ContentHash, FilePath, PrNumber, PushId, ShipId } from "../../../src/domain/ids"
import type { ChunkReview } from "../../../src/domain/review"
import type { NextStep, PrStatus, PrView } from "../../../src/domain/ship"
import type { ChangeView, ChunkSummary } from "../../../src/domain/view"
import {
  NewPushId,
  NewShipId,
  OpenPullRequest,
  PrActionsMessage,
  PrActionsNoDeps,
  UpdatePullRequest
} from "./PrActions"

const approved: ChunkReview = { _tag: "Approved" }
const unreviewed: ChunkReview = { _tag: "Unreviewed" }

const plan: ReadonlyArray<readonly [string, string, string, ReadonlyArray<string>]> = [
  ["write-batch", "Queue frames in a WriteBatch", "Adds `WriteBatch`.\nNothing uses it yet.", []],
  ["commit-draft", "Commit a batch in one transaction", "Adds `commitDraft()`.\nRelies on write-batch.", ["write-batch"]],
  ["retry-commit", "Retry a failed commit", "Adds `retryCommit()`.\nStands alone.", []],
  ["writer-commits", "Writer commits batches", "`write()` commits.\nRelies on 01-03.", ["write-batch", "commit-draft", "retry-commit"]],
  ["drop-legacy", "Remove the legacy flush", "Deletes `legacyFlush()`.\nRelies on 04.", ["writer-commits"]]
]

const chunks = (...approvedNums: ReadonlyArray<number>): ReadonlyArray<ChunkSummary> =>
  plan.map(([id, title, summary, dependsOn], index) => ({
    id: ChunkId.make(id),
    hash: ContentHash.make(`hash-${index}`),
    num: index + 1,
    title,
    summary,
    dependsOn: dependsOn.map((dependency) => ChunkId.make(dependency)),
    files: [{ _tag: "Modified", path: FilePath.make(`${id}.ts`), adds: 3, dels: 1 }],
    review: approvedNums.includes(index + 1) ? approved : unreviewed,
    adds: 3,
    dels: 1
  }))

const head = CommitSha.make("3e1a9f0")

const viewOf = (list: ReadonlyArray<ChunkSummary>, prs: ReadonlyArray<PrView> = []): ChangeView => ({
  branch: "feature",
  base: { ref: "origin/main", sha: CommitSha.make("base") },
  head,
  chunker: { _tag: "Plan", agent: "Claude Code" },
  overview: null,
  chunks: list,
  totals: { files: list.length, adds: 15, dels: 5 },
  progress: { approved: list.filter((chunk) => chunk.review._tag === "Approved").length, total: list.length },
  comments: [],
  unsent: 0,
  chat: [],
  session: null,
  prs,
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "show" },
  lastVisit: null
})

const shipId = ShipId.make("ship-1")

const shipped = (number: number, status: PrStatus, next: NextStep = { _tag: "None" }): PrView => ({
  number: PrNumber.make(number),
  url: "",
  head: number === 1290 ? "feature-write-batch" : "feature-commit-draft",
  commit: CommitSha.make("c1"),
  chunk: ChunkId.make(number === 1290 ? "write-batch" : "commit-draft"),
  status,
  unreachable: null,
  next
})

const pushId = PushId.make("push-1")

const mounted = Effect.map(HtmlScene.make(PrActionsNoDeps, {}), (s) =>
  s.expectExact(NewShipId.make(), NewPushId.make())
    .resolve(NewShipId, PrActionsMessage.MadeShipId({ id: shipId }))
    .resolve(NewPushId, PrActionsMessage.MadePushId({ id: pushId })))

const openButton = (name: RegExp) => HtmlLocator.role("button", { name })
const dialog = HtmlLocator.role("dialog")
const rows = Locator.className("sr")
const viaGraphite = { setting: "detect", tool: "graphite" } as const

describe("PrActions (S-20 to S-22)", () => {
  it.effect("ships the approved chunks from 01 with no gap, one PR each, each on the one below, via the stack tool", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 2, 3, 5))).loaded("tool", viaGraphite)
        .expect(openButton(/^Ship 3 chunks$/)).toExist()
        .click(openButton(/^Ship 3 chunks$/))
        .expect(HtmlLocator.role("heading", { name: "Ship stack · via Graphite" })).toExist()
        .expect(Locator.className("dlg-meta")).toHaveText("feature → main")
        .expect(rows).toHaveCount(3)
        .expect(Locator.className("op-rows")).toHaveText(
          /^01Queue frames in a WriteBatchPR on main\+3−102.*PR on 01.*03Retry a failed commitPR on 02\+3−1$/
        )
        .expect(Locator.className("op-later")).toHaveText("04–05 not approved yet: ship them later on top")
        .expect(Locator.className("dlg-note")).toHaveText("Comments, chat and approvals stay on this machine.")
        .click(Locator.inside(dialog, openButton(/^Open 3 PRs/)))
        .expectExact(OpenPullRequest.make({
          change: { branch: "feature", base: "origin/main", head },
          id: shipId,
          chunks: [ChunkId.make("write-batch"), ChunkId.make("commit-draft"), ChunkId.make("retry-commit")]
        }))
        .resolve(OpenPullRequest, PrActionsMessage.Opened())
        .resolve(NewShipId, PrActionsMessage.MadeShipId({ id: ShipId.make("ship-2") }))
        .expect(dialog).toHaveCount(0)
    }))

  it.effect("S-22: chunks approved later ship on top of the last PR", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 2, 3), [shipped(1290, { _tag: "Draft" })])).keepPending("tool")
        .click(openButton(/^Ship 2 more$/))
        .expect(HtmlLocator.role("heading", { name: "Ship stack" })).toExist()
        .expect(rows).toHaveCount(2)
        .expect(Locator.className("op-rows")).toHaveText(/^02.*PR on 01.*03.*PR on 02/)
        .expect(Locator.className("op-later")).toHaveText("04–05 not approved yet: ship them later on top")
    }))

  it.effect("says why when GitHub can't be reached, and keeps the dialog open", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1))).loaded("tool", viaGraphite)
        .click(openButton(/^Ship 1 chunk$/))
        .click(Locator.inside(dialog, openButton(/^Open 1 PR/)))
        .expectExact(OpenPullRequest.make({
          change: { branch: "feature", base: "origin/main", head },
          id: shipId,
          chunks: [ChunkId.make("write-batch")]
        }))
        .resolve(OpenPullRequest, PrActionsMessage.Failed({ reason: "error connecting to api.github.com" }))
        .expect(HtmlLocator.role("alert")).toHaveText("Couldn't open the PRs: error connecting to api.github.com")
        .expect(dialog).toExist()
    }))

  it.effect("is off with the reason until 01 is approved", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(2, 3))).loaded("tool", viaGraphite)
        .expect(openButton(/^Ship$/)).toHaveAttribute("title", "Approve 01 first")
        .click(openButton(/^Ship$/))
        .expect(dialog).toHaveCount(0)
    }))

  it.effect("S-21: a shipped chunk changed: the PR button pushes the new commits instead", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 2), [shipped(1290, { _tag: "Draft" }, { _tag: "Push" })])).keepPending("tool")
        .expect(openButton(/^Ship/)).toHaveCount(0)
        .click(openButton(/^Push #1290$/))
        .expectExact(UpdatePullRequest.make({
          step: "push",
          number: PrNumber.make(1290),
          change: { branch: "feature", base: "origin/main", head },
          id: pushId
        }))
        .resolve(UpdatePullRequest, PrActionsMessage.Updated())
        .resolve(NewPushId, PrActionsMessage.MadePushId({ id: PushId.make("push-2") }))
    }))

  it.effect("S-22: the PR under it merged: restack it onto main, and say why when that fails", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 2), [
        shipped(1290, { _tag: "Merged" }),
        shipped(1291, { _tag: "Draft" }, { _tag: "Retarget", onto: "main" })
      ])).keepPending("tool")
        .expect(Locator.className("op-next")).toHaveAttribute("title", "Restack #1291 onto main")
        .click(openButton(/^Restack #1291$/))
        .expectExact(UpdatePullRequest.make({
          step: "retarget",
          number: PrNumber.make(1291),
          change: { branch: "feature", base: "origin/main", head },
          id: pushId
        }))
        .resolve(UpdatePullRequest, PrActionsMessage.Failed({ reason: "Restack conflicts in src/frames/writer.ts" }))
        .expect(HtmlLocator.role("alert")).toHaveText("Restack conflicts in src/frames/writer.ts")
    }))
})
