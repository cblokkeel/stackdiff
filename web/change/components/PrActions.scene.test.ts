import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommitSha, ContentHash, FilePath, PrNumber, PushId, ShipId } from "../../../src/domain/ids"
import type { ChunkReview } from "../../../src/domain/review"
import type { ShipSettingsView } from "../../../src/api/Api"
import {
  BranchTemplate,
  defaultShipSettings,
  type NextStep,
  type PrStatus,
  type PrView,
  TitleTemplate,
  toolChoices
} from "../../../src/domain/ship"
import type { ChangeView, ChunkSummary } from "../../../src/domain/view"
import {
  NewPushId,
  NewShipId,
  OpenPullRequest,
  PrActionsMessage,
  PrActionsNoDeps,
  UpdatePullRequest
} from "./PrActions"
import { PushPreview, PushPreviewMessage } from "./PushPreview"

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
  untracked: [],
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

const shipped = (number: number, status: PrStatus, next: NextStep = { _tag: "None" }): PrView => {
  const [chunk] = plan[number - 1290]!
  return {
    number: PrNumber.make(number),
    url: "",
    head: `feature-${chunk}`,
    commit: CommitSha.make("c1"),
    chunk: ChunkId.make(chunk),
    status,
    unreachable: null,
    next,
    described: false
  }
}

const pushId = PushId.make("push-1")

const mounted = Effect.map(HtmlScene.make(PrActionsNoDeps, {}), (s) =>
  s.expectExact(NewShipId.make(), NewPushId.make())
    .resolve(NewShipId, PrActionsMessage.MadeShipId({ id: shipId }))
    .resolve(NewPushId, PrActionsMessage.MadePushId({ id: pushId })))

const openButton = (name: RegExp) => HtmlLocator.role("button", { name })
const dialog = HtmlLocator.role("dialog")
const rows = Locator.className("sr")
const savedWith = (settings = defaultShipSettings): ShipSettingsView => ({
  settings,
  ...toolChoices({ gt: true, graphiteRepo: true, gh: true, ghStack: false, ghStackRepo: false })
})
const viaGraphite = savedWith()

describe("PrActions (S-20 to S-22)", () => {
  it.effect("ships the approved chunks from 01 with no gap, one PR each, each on the one below, via the stack tool", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 2, 3, 5))).loaded("saved", viaGraphite)
        .expect(openButton(/^Ship 3 chunks$/)).toExist()
        .click(openButton(/^Ship 3 chunks$/))
        .expect(HtmlLocator.role("heading", { name: "Ship stack" })).toExist()
        .expect(Locator.className("dlg-meta")).toHaveText("feature → main")
        .expect(rows).toHaveCount(3)
        .expect(Locator.className("op-rows")).toHaveText(
          /^01Queue frames in a WriteBatchwrite-batchPR on main\+3−102.*PR on 01.*03Retry a failed commitretry-commitPR on 02\+3−1$/
        )
        .expect(Locator.className("op-later")).toHaveText("04–05 not approved yet: ship them later on top")
        .expect(Locator.className("dlg-note")).toHaveText("Comments, chat and approvals stay on this machine.")
        .click(Locator.inside(dialog, openButton(/^Open 3 PRs/)))
        .expectExact(OpenPullRequest.make({
          change: { branch: "feature", base: "origin/main", head },
          id: shipId,
          chunks: [ChunkId.make("write-batch"), ChunkId.make("commit-draft"), ChunkId.make("retry-commit")],
          settings: defaultShipSettings
        }))
        .resolve(OpenPullRequest, PrActionsMessage.Opened())
        .resolve(NewShipId, PrActionsMessage.MadeShipId({ id: ShipId.make("ship-2") }))
        .expect(dialog).toHaveCount(0)
    }))

  it.effect("Open is off while it opens: a second click or ⌘↵ starts no second ship", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const opening = Locator.inside(dialog, openButton(/^Opening…/))
      const ship = OpenPullRequest.make({
        change: { branch: "feature", base: "origin/main", head },
        id: shipId,
        chunks: [ChunkId.make("write-batch"), ChunkId.make("commit-draft")],
        settings: defaultShipSettings
      })
      s.loaded("change", viewOf(chunks(1, 2))).loaded("saved", viaGraphite)
        .click(openButton(/^Ship 2 chunks$/))
        .click(Locator.inside(dialog, openButton(/^Open 2 PRs/)))
        .expectExact(ship)
        .keepPending(ship)
        .expect(opening).toHaveAttribute("aria-busy", "true")
        .expect(opening).toHaveAttribute("aria-disabled", "true")
        .click(opening)
        .expectIgnored()
        .keydown(opening, "Enter", { meta: true })
        .expectExact(ship)
        .resolve(OpenPullRequest, PrActionsMessage.Opened())
        .resolve(NewShipId, PrActionsMessage.MadeShipId({ id: ShipId.make("ship-2") }))
    }))

  it.effect("Push is off while it pushes: a second click starts no second push", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const pushing = openButton(/^Pushing…$/)
      const push = UpdatePullRequest.make({
        step: "push",
        number: PrNumber.make(1290),
        change: { branch: "feature", base: "origin/main", head },
        id: pushId
      })
      s.loaded("change", viewOf(chunks(1, 2), [shipped(1290, { _tag: "Draft" }, { _tag: "Push" })])).keepPending("saved")
        .click(openButton(/^Push 01$/))
        .expectExact(push)
        .keepPending(push)
        .expect(pushing).toHaveAttribute("aria-busy", "true")
        .click(pushing)
        .expectIgnored()
        .expectExact(push)
        .resolve(UpdatePullRequest, PrActionsMessage.Updated())
        .sent(PushPreview, PushPreviewMessage.Left())
        .resolve(NewPushId, PrActionsMessage.MadePushId({ id: PushId.make("push-2") }))
    }))

  it.effect("S-22: chunks approved later ship on top of the last PR; Open waits for the ship settings", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 2, 3), [shipped(1290, { _tag: "Draft" })])).keepPending("saved")
        .click(openButton(/^Ship 2 more$/))
        .expect(HtmlLocator.role("heading", { name: "Ship stack" })).toExist()
        .expect(Locator.inside(dialog, openButton(/^Open 2 PRs/))).toHaveAttribute("title", "Reading the ship settings…")
        .expect(rows).toHaveCount(2)
        .expect(Locator.className("op-rows")).toHaveText(/^02.*PR on 01.*03.*PR on 02/)
        .expect(Locator.className("op-later")).toHaveText("04–05 not approved yet: ship them later on top")
    }))

  it.effect("says why when GitHub can't be reached, and keeps the dialog open", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1))).loaded("saved", viaGraphite)
        .click(openButton(/^Ship 1 chunk$/))
        .click(Locator.inside(dialog, openButton(/^Open 1 PR/)))
        .expectExact(OpenPullRequest.make({
          change: { branch: "feature", base: "origin/main", head },
          id: shipId,
          chunks: [ChunkId.make("write-batch")],
          settings: defaultShipSettings
        }))
        .resolve(OpenPullRequest, PrActionsMessage.Failed({ reason: "error connecting to api.github.com" }))
        .expect(HtmlLocator.role("alert")).toHaveText("Couldn't open the PRs: error connecting to api.github.com")
        .expect(dialog).toExist()
    }))

  it.effect("points to Ship once every chunk is approved: the button turns primary", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 2, 3, 5))).loaded("saved", viaGraphite)
        .expect(openButton(/^Ship 3 chunks$/)).toHaveAttribute("data-tone", "secondary")
        .loaded("change", viewOf(chunks(1, 2, 3, 4, 5)))
        .expect(openButton(/^Ship 5 chunks$/)).toHaveAttribute("data-tone", "primary")
    }))

  it.effect("is off with the reason until 01 is approved", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(2, 3))).loaded("saved", viaGraphite)
        .expect(openButton(/^Ship$/)).toHaveAttribute("title", "Approve 01 first")
        .click(openButton(/^Ship$/))
        .expectIgnored()
        .expect(dialog).toHaveCount(0)
    }))

  it.effect("S-21: a shipped chunk changed: the PR button pushes the new commits instead", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 2), [shipped(1290, { _tag: "Draft" }, { _tag: "Push" })])).keepPending("saved")
        .expect(openButton(/^Ship/)).toHaveCount(0)
        .click(openButton(/^Push 01$/))
        .expectExact(UpdatePullRequest.make({
          step: "push",
          number: PrNumber.make(1290),
          change: { branch: "feature", base: "origin/main", head },
          id: pushId
        }))
        .resolve(UpdatePullRequest, PrActionsMessage.Updated())
        .sent(PushPreview, PushPreviewMessage.Left())
        .resolve(NewPushId, PrActionsMessage.MadePushId({ id: PushId.make("push-2") }))
    }))

  it.effect("S-22: the PR under it merged: restack it onto main, and say why when that fails until you dismiss it", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewOf(chunks(1, 2), [
        shipped(1290, { _tag: "Merged" }),
        shipped(1291, { _tag: "Draft" }, { _tag: "Retarget", onto: "main" })
      ])).keepPending("saved")
        .expect(openButton(/^Restack 02$/)).toHaveAttribute(
          "title",
          "Rebuild #1291 and the PRs above it on main, one commit each:\n02 Commit a batch in one transaction"
        )
        .click(openButton(/^Restack 02$/))
        .expectExact(UpdatePullRequest.make({
          step: "retarget",
          number: PrNumber.make(1291),
          change: { branch: "feature", base: "origin/main", head },
          id: pushId
        }))
        .resolve(UpdatePullRequest, PrActionsMessage.Failed({ reason: "Restack conflicts in src/frames/writer.ts" }))
        .expect(HtmlLocator.role("alert")).toHaveText("Restack conflicts in src/frames/writer.ts")
        .click(HtmlLocator.role("button", { name: "Dismiss" }))
        .expect(HtmlLocator.role("alert")).toHaveCount(0)
    }))

  it.effect("Push names the chunks it rebuilds, the PR's and every open one above it, and lists their titles", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const push = openButton(/^Push 02–04$/)
      s.loaded("change", viewOf(chunks(1, 2, 3, 4), [
        shipped(1290, { _tag: "Draft" }),
        shipped(1291, { _tag: "Draft" }, { _tag: "Push" }),
        shipped(1292, { _tag: "Draft" }),
        shipped(1293, { _tag: "Draft" })
      ])).keepPending("saved")
        .expect(push).toHaveAttribute(
          "title",
          "Rebuild #1291 and the PRs above it, one commit each:\n" +
            "02 Commit a batch in one transaction\n03 Retry a failed commit\n04 Writer commits batches"
        )
    }))

  it.effect("hovering or focusing Push marks its chunks in the rail until the pointer or focus leaves", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const next = Locator.className("op-next")
      const hovered = PushPreviewMessage.Hovered({ number: PrNumber.make(1291) })
      s.loaded("change", viewOf(chunks(1, 2), [
        shipped(1290, { _tag: "Draft" }),
        shipped(1291, { _tag: "Draft" }, { _tag: "Push" })
      ])).keepPending("saved")
        .fire(next, "pointerenter", {})
        .sent(PushPreview, hovered)
        .fire(next, "pointerleave", {})
        .sent(PushPreview, PushPreviewMessage.Left())
        .fire(openButton(/^Push 02$/), "focusin", { within: false })
        .sent(PushPreview, hovered)
        .fire(openButton(/^Push 02$/), "focusout", { within: false, disabled: false })
        .sent(PushPreview, PushPreviewMessage.Left())
    }))

  it.effect("names each row's branch from the template as you type, and ships with the settings shown", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const template = HtmlLocator.role("textbox", { name: /Branch name/ })
      s.loaded("change", { ...viewOf(chunks(1, 2, 3)), branch: "LIN-482-frames" }).loaded("saved", viaGraphite)
        .click(openButton(/^Ship 3 chunks$/))
        .expect(template).toHaveValue("{chunk}")
        .expect(Locator.className("op-rows")).toHaveText(/write-batch.*commit-draft/)
        .type(template, "LIN-482-{chunk}")
        .expect(Locator.className("op-rows")).toHaveText(
          /LIN-482-write-batch.*LIN-482-commit-draft.*LIN-482-retry-commit/
        )
        .expect(Locator.className("op-move")).toHaveText(
          "Then you are on LIN-482-retry-commit: your files stay as they are, staged changes get unstaged."
        )
        .click(HtmlLocator.role("button", { name: /^git \+ gh$/ }))
        .click(Locator.inside(dialog, openButton(/^Open 3 PRs/)))
        .expectExact(OpenPullRequest.make({
          change: { branch: "LIN-482-frames", base: "origin/main", head },
          id: shipId,
          chunks: [ChunkId.make("write-batch"), ChunkId.make("commit-draft"), ChunkId.make("retry-commit")],
          settings: { ...defaultShipSettings, tool: "git", branchTemplate: BranchTemplate.make("LIN-482-{chunk}") }
        }))
        .resolve(OpenPullRequest, PrActionsMessage.Opened())
        .resolve(NewShipId, PrActionsMessage.MadeShipId({ id: ShipId.make("ship-2") }))
        .expect(dialog).toHaveCount(0)
    }))

  it.effect("titles each row from the title template as you type, and ships with it and the description instructions", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const title = HtmlLocator.role("textbox", { name: /Title/ })
      const instructions = HtmlLocator.role("textbox", { name: /Description/ })
      const saved = savedWith({ ...defaultShipSettings, instructions: "Follow the PR template." })
      s.loaded("change", viewOf(chunks(1, 2))).loaded("saved", saved)
        .click(openButton(/^Ship 2 chunks$/))
        .expect(title).toHaveValue("")
        .expect(title).toHaveAttribute("placeholder", "{title}")
        .expect(instructions).toHaveValue("Follow the PR template.")
        .expect(Locator.className("op-rows")).toHaveText(/^01Queue frames in a WriteBatch.*02Commit a batch in one transaction/)
        .type(title, "WRK-2749: {title}")
        .expect(Locator.className("op-rows")).toHaveText(
          /^01WRK-2749: Queue frames in a WriteBatch.*02WRK-2749: Commit a batch in one transaction/
        )
        .type(instructions, "Lead with why.\nLink WRK-2749.")
        .click(Locator.inside(dialog, openButton(/^Open 2 PRs/)))
        .expectExact(OpenPullRequest.make({
          change: { branch: "feature", base: "origin/main", head },
          id: shipId,
          chunks: [ChunkId.make("write-batch"), ChunkId.make("commit-draft")],
          settings: {
            ...defaultShipSettings,
            tool: "auto",
            titleTemplate: TitleTemplate.make("WRK-2749: {title}"),
            instructions: "Lead with why.\nLink WRK-2749."
          }
        }))
        .resolve(OpenPullRequest, PrActionsMessage.Opened())
        .resolve(NewShipId, PrActionsMessage.MadeShipId({ id: ShipId.make("ship-2") }))
    }))

  it.effect("refuses a title template with a field it doesn't know: inline error, Open off", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const title = HtmlLocator.role("textbox", { name: /Title/ })
      const openPrs = Locator.inside(dialog, openButton(/^Open 1 PR/))
      s.loaded("change", viewOf(chunks(1))).loaded("saved", viaGraphite)
        .click(openButton(/^Ship 1 chunk$/))
        .type(title, "{chunk}: {title}")
        .expect(Locator.className("fld-error")).toHaveText("{chunk} is not a field: use {title}")
        .expect(title).toHaveAttribute("aria-invalid", "true")
        .expect(openPrs).toHaveAttribute("title", "{chunk} is not a field: use {title}")
        .click(openPrs)
        .expectIgnored()
    }))

  it.effect("refuses a template that names no valid, distinct branches: inline error, Open off", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const template = HtmlLocator.role("textbox", { name: /Branch name/ })
      const openPrs = Locator.inside(dialog, openButton(/^Open 2 PRs/))
      s.loaded("change", viewOf(chunks(1, 2))).loaded("saved", viaGraphite)
        .click(openButton(/^Ship 2 chunks$/))
        .type(template, "LIN-482")
        .expect(Locator.className("fld-error")).toHaveText("Use {chunk} or {n}, so each PR gets its own branch")
        .expect(openPrs).toHaveAttribute("title", "Use {chunk} or {n}, so each PR gets its own branch")
        .expect(Locator.className("sr-branch")).toHaveCount(0)
        .type(template, "{branch}-{chunk}")
        .expect(Locator.className("fld-error")).toHaveText("{branch} is not a field: use {chunk} or {n}")
        .type(template, "{chunk}..x")
        .expect(Locator.className("fld-error")).toHaveText("write-batch..x is not a valid branch name")
        .type(template, "{title}")
        .expect(Locator.className("fld-error")).toHaveText("{title} is not a field: use {chunk} or {n}")
        .click(openPrs)
        .expectIgnored()
        .expect(openPrs).toHaveAttribute("title", "{title} is not a field: use {chunk} or {n}")
    }))

  it.effect("shows what Auto picks, and why a tool can't run: it can't be picked", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const noInit = {
        settings: defaultShipSettings,
        ...toolChoices({ gt: true, graphiteRepo: false, gh: true, ghStack: false, ghStackRepo: false })
      }
      s.loaded("change", viewOf(chunks(1))).loaded("saved", noInit)
        .click(openButton(/^Ship 1 chunk$/))
        .expect(HtmlLocator.role("button", { name: "Auto · git + gh" })).toHaveAttribute("aria-pressed", "true")
        .expect(HtmlLocator.role("button", { name: "Graphite" })).toHaveAttribute("title", "run `gt init` in this repo first")
        .expect(Locator.className("op-blocked")).toHaveText(
          "Graphite: run `gt init` in this repo firstgh stack: gh stack extension not installed"
        )
        .click(HtmlLocator.role("button", { name: "Graphite" }))
        .expect(HtmlLocator.role("button", { name: "Graphite" })).toHaveAttribute("aria-pressed", "false")
        .expect(HtmlLocator.role("button", { name: "Auto · git + gh" })).toHaveAttribute("aria-pressed", "true")
    }))

  it.effect("a saved tool that can no longer run keeps Open off with the reason", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const gone = {
        settings: { ...defaultShipSettings, tool: "graphite" as const },
        ...toolChoices({ gt: false, graphiteRepo: true, gh: true, ghStack: false, ghStackRepo: false })
      }
      s.loaded("change", viewOf(chunks(1))).loaded("saved", gone)
        .click(openButton(/^Ship 1 chunk$/))
        .expect(Locator.inside(dialog, openButton(/^Open 1 PR/))).toHaveAttribute("title", "gt not installed")
    }))
})
