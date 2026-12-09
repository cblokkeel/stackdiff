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
  head: `feature-${number - 1289}`,
  commit: CommitSha.make("c1"),
  chunks: [ChunkId.make(number === 1290 ? "write-batch" : "commit-draft")],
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
const row = (num: string) => HtmlLocator.role("checkbox", { name: new RegExp(`^${num}`) })
const dialog = HtmlLocator.role("dialog")

describe("PrActions (S-20 to S-22)", () => {
  it.effect("the button counts the approved chunks from 01 with no gap, and the dialog ticks them", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 2, 3)))
        .expect(openButton(/^Open PR · 3 chunks$/)).toExist()
        .click(openButton(/^Open PR · 3 chunks$/))
        .expect(HtmlLocator.role("heading", { name: "Ship part of the stack" })).toExist()
        .expect(Locator.className("dlg-meta")).toHaveText("feature-1 → main")
        .expect(Locator.className("op-count")).toHaveText("3 of 5 ticked")
        .expect(row("01")).toHaveAttribute("aria-checked", "true")
        .expect(row("04")).toHaveAttribute("aria-checked", "false")
        .expect(Locator.className("op-push")).toHaveText("Pushes feature-1 off main · 04–05 stay on the stack, restacked on top")
        .expect(Locator.className("dlg-note")).toHaveText("Comments, chat and approvals stay on this machine.")
    }))

  it.effect("ticking a chunk ticks what it needs, tagged; unticking unticks what depends on it", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 2, 3)))
        .click(openButton(/^Open PR/))
        .click(row("05"))
        .expect(row("04")).toHaveAttribute("aria-checked", "true")
        .expect(Locator.inside(row("04"), Locator.className("tag"))).toHaveCount(2)
        .expect(row("04")).toHaveText(/needed by 05.*Not approved/)
        .expect(Locator.className("op-count")).toHaveText("5 of 5 ticked")
        .expect(Locator.className("dlg-meta")).toHaveText("feature → main")
        .expect(Locator.className("op-push")).toHaveText("Pushes feature as it is, for a PR into main")
        .click(row("02"))
        .expect(row("04")).toHaveAttribute("aria-checked", "false")
        .expect(row("05")).toHaveAttribute("aria-checked", "false")
        .expect(Locator.className("op-count")).toHaveText("2 of 5 ticked")
    }))

  it.effect("drafts the title and description from the ticked chunks, keeps your edits, and opens the PR", () =>
    Effect.gen(function*() {
      const title = HtmlLocator.role("textbox", { name: /Title/ })
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 3)))
        .expect(openButton(/^Open PR · 1 chunk$/)).toExist()
        .click(openButton(/^Open PR/))
        .type(title, "Batch frame writes")
        .click(row("02"))
        .click(row("03"))
        .click(Locator.inside(dialog, openButton(/^Open PR · 3 chunks/)))
        .expectExact(OpenPullRequest.make({
          change: { branch: "feature", base: "origin/main", head },
          id: shipId,
          chunks: [ChunkId.make("write-batch"), ChunkId.make("commit-draft"), ChunkId.make("retry-commit")],
          title: "Batch frame writes",
          body: [
            "Ships 3 of the 5 chunks in this stack.",
            "",
            "- Queue frames in a WriteBatch (01): Adds `WriteBatch`.",
            "- Commit a batch in one transaction (02): Adds `commitDraft()`.",
            "- Retry a failed commit (03): Adds `retryCommit()`."
          ].join("\n")
        }))
        .resolve(OpenPullRequest, PrActionsMessage.Opened())
        .resolve(NewShipId, PrActionsMessage.MadeShipId({ id: ShipId.make("ship-2") }))
        .expect(dialog).toHaveCount(0)
    }))

  it.effect("says why when GitHub can't be reached, and keeps the dialog open", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1)))
        .click(openButton(/^Open PR/))
        .click(Locator.inside(dialog, openButton(/^Open PR · 1 chunk/)))
        .expectExact(OpenPullRequest.make({
          change: { branch: "feature", base: "origin/main", head },
          id: shipId,
          chunks: [ChunkId.make("write-batch")],
          title: "Queue frames in a WriteBatch",
          body: "Ships 1 of the 5 chunks in this stack.\n\n- Queue frames in a WriteBatch (01): Adds `WriteBatch`."
        }))
        .resolve(OpenPullRequest, PrActionsMessage.Failed({ reason: "error connecting to api.github.com" }))
        .expect(HtmlLocator.role("alert")).toHaveText("Couldn't open the PR: error connecting to api.github.com")
        .expect(dialog).toExist()
    }))

  it.effect("is off with the reason until a chunk is approved, and while a PR waits for a push", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks()))
        .expect(openButton(/^Open PR$/)).toHaveAttribute("title", "Approve 01 first")
        .click(openButton(/^Open PR$/))
        .expect(dialog).toHaveCount(0)
    }))

  it.effect("S-21: a shipped chunk changed: the PR button pushes the new commits instead", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 2), [shipped(1290, { _tag: "Draft" }, { _tag: "Push" })]))
        .expect(openButton(/^Open PR/)).toHaveCount(0)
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
      ]))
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
