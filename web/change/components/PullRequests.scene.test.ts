import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Popover, PopoverEvents } from "effect/ui/kit"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommitSha, PrNumber, SessionId } from "../../../src/domain/ids"
import type { SessionView } from "../../../src/domain/session"
import type { NextStep, PrStatus, PrView } from "../../../src/domain/ship"
import type { ChangeView } from "../../../src/domain/view"
import { AskForDescriptions, CheckGitHub, PullRequestsMessage, PullRequestsNoDeps } from "./PullRequests"

const head = CommitSha.make("3e1a9f0")

const pr = (number: number, status: PrStatus | null, next: NextStep = { _tag: "None" }, unreachable: string | null = null): PrView => ({
  number: PrNumber.make(number),
  url: `https://github.invalid/pull/${number}`,
  head: `feature-${number - 1289}`,
  commit: CommitSha.make("c"),
  chunk: ChunkId.make("a"),
  status,
  unreachable,
  next,
  described: false
})

const viewWith = (prs: ReadonlyArray<PrView>): ChangeView => ({
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head,
  untracked: [],
  chunker: { _tag: "PerFile" },
  overview: null,
  chunks: [],
  totals: { files: 0, adds: 0, dels: 0 },
  progress: { approved: 0, total: 0 },
  comments: [],
  unsent: 0,
  chat: [],
  session: null,
  prs,
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "show" },
  lastVisit: null
})

const agent = (status: SessionView["status"]): SessionView => ({ id: SessionId.make("s_1"), agent: "Claude Code", status })

const mounted = Effect.map(HtmlScene.make(PullRequestsNoDeps, {}), (s) =>
  s.expectExact(CheckGitHub.make({})).resolve(CheckGitHub, PullRequestsMessage.Checked()))

describe("PullRequests (S-23)", () => {
  it.effect("S-23: shows the PR's number and GitHub status next to the branch, linked to GitHub, checked on load", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewWith([pr(1290, { _tag: "WaitingForChanges", comments: 3 })]))
        .expect(HtmlLocator.role("link", { name: "#1290 Waiting for changes · 3" }))
        .toHaveAttribute("href", "https://github.invalid/pull/1290")
    }))

  it.effect("S-22: several PRs fold into one chip that lists each one's status", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewWith([pr(1290, { _tag: "WaitingForChanges", comments: 3 }), pr(1291, null), pr(1292, { _tag: "Draft" })]))
        .expect(HtmlLocator.role("link")).toHaveCount(0)
        .expect(HtmlLocator.role("button", { name: "3 PRs" })).toExist()
        .childEmit(Popover, PopoverEvents.RequestedOpen({ triggerId: null, reason: "trigger-press" }))
        .expect(HtmlLocator.role("dialog", { name: "Pull requests" })).toExist()
        .expect(HtmlLocator.role("link", { name: "#1290 Waiting for changes · 3" })).toExist()
        .expect(HtmlLocator.role("link", { name: "#1291 checking" })).toHaveAttribute("data-tone", "neutral")
    }))

  it.effect("section 14: says GitHub is unreachable and keeps the last status", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewWith([pr(1290, { _tag: "Draft" }, { _tag: "None" }, "error connecting to api.github.com")]))
        .expect(Locator.className("prs-unreachable")).toHaveAttribute("title", "error connecting to api.github.com")
        .expect(HtmlLocator.role("link", { name: "#1290 Draft" })).toExist()
    }))

  it.effect("each PR says when the agent wrote its description; the ask button goes once every open PR has one", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const described = { ...pr(1290, { _tag: "Draft" }), described: true }
      s.loaded("change", viewWith([described]))
        .expect(Locator.className("prs-described")).toHaveText("description written")
        .expect(HtmlLocator.role("button", { name: "Ask agent for descriptions" })).toHaveCount(0)
        .loaded("change", viewWith([described, pr(1291, { _tag: "Draft" })]))
        .childEmit(Popover, PopoverEvents.RequestedOpen({ triggerId: null, reason: "trigger-press" }))
        .expect(Locator.inside(HtmlLocator.role("dialog", { name: "Pull requests" }), Locator.className("prs-described")))
        .toHaveCount(1)
        .expect(HtmlLocator.role("button", { name: "Ask agent for descriptions" })).toExist()
    }))

  it.effect("the ask button is off with the reason while no agent is connected", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const ask = HtmlLocator.role("button", { name: "Ask agent for descriptions" })
      s.loaded("change", { ...viewWith([pr(1290, { _tag: "Draft" })]), session: agent({ _tag: "Ended" }) })
        .expect(ask).toHaveAttribute("aria-disabled", "true")
        .expect(ask).toHaveAttribute("title", "No agent is connected")
        .click(ask)
        .expectIgnored()
    }))

  it.effect("asks the connected agent, is off while it asks, and shows why it failed until you dismiss it", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const ask = AskForDescriptions.make({ change: { branch: "feature", base: "main", head } })
      s.loaded("change", { ...viewWith([pr(1290, { _tag: "Draft" })]), session: agent({ _tag: "Waiting" }) })
        .click(HtmlLocator.role("button", { name: "Ask agent for descriptions" }))
        .expectExact(ask)
        .keepPending(ask)
        .expect(HtmlLocator.role("button", { name: "Asking…" })).toHaveAttribute("aria-busy", "true")
        .click(HtmlLocator.role("button", { name: "Asking…" }))
        .expectIgnored()
        .resolve(AskForDescriptions, PullRequestsMessage.Asked())
        .click(HtmlLocator.role("button", { name: "Ask agent for descriptions" }))
        .expectExact(ask)
        .resolve(AskForDescriptions, PullRequestsMessage.Failed({ reason: "No agent is connected. Nothing was asked." }))
        .expect(HtmlLocator.role("alert")).toHaveText("No agent is connected. Nothing was asked.")
        .click(HtmlLocator.role("button", { name: "Dismiss" }))
        .expect(HtmlLocator.role("alert")).toHaveCount(0)
    }))
})
