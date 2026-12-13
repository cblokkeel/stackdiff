import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { CommitSha, SessionId } from "../../../src/domain/ids"
import type { AgentStatus } from "../../../src/domain/session"
import type { ChangeView } from "../../../src/domain/view"
import { AgentSessionMessage, AgentSessionNoDeps, EndSession } from "./AgentSession"
import { clockTime } from "./CommentThread"

const head = CommitSha.make("a1c9e2f")

const viewWith = (status: AgentStatus | null): ChangeView => ({
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head,
  untracked: [],
  chunker: { _tag: "Plan", agent: "Claude Code" },
  overview: null,
  chunks: [],
  totals: { files: 0, adds: 0, dels: 0 },
  progress: { approved: 0, total: 0 },
  comments: [],
  unsent: 0,
  chat: [],
  session: status === null ? null : { id: SessionId.make("s_7f3a"), agent: "Claude Code", status },
  prs: [],
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "show" },
  lastVisit: null
})

const mounted = HtmlScene.make(AgentSessionNoDeps, {})

describe("AgentSession (section 03, Agent session)", () => {
  it.effect("shows nothing when the agent didn't open the review", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewWith(null)).expect(Locator.className("ag")).toHaveCount(0)
    }))

  const cases: ReadonlyArray<readonly [AgentStatus, string, string]> = [
    [{ _tag: "Waiting" }, "waiting", "waiting"],
    [{ _tag: "Working", comments: 3, messages: 0, since: 0 }, "working", `working · 3 comments · since ${clockTime(0)}`],
    [{ _tag: "Working", comments: 1, messages: 0, since: 0 }, "working", `working · 1 comment · since ${clockTime(0)}`],
    [{ _tag: "Working", comments: 0, messages: 1, since: 0 }, "working", `working · 1 chat message · since ${clockTime(0)}`],
    [{ _tag: "Working", comments: 2, messages: 2, since: 0 }, "working", `working · 2 comments · 2 chat messages · since ${clockTime(0)}`],
    [{ _tag: "Offline", queued: 2 }, "offline", "offline · 2 queued"],
    [{ _tag: "Offline", queued: 0 }, "offline", "offline"],
    [{ _tag: "Ended" }, "ended", "session ended"]
  ]

  for (const [status, state, label] of cases) {
    it.effect(`shows Claude Code · ${label}`, () =>
      Effect.gen(function*() {
        const s = yield* mounted
        s.loaded("change", viewWith(status))
          .expect(Locator.className("ag")).toHaveAttribute("data-state", state)
          .expect(Locator.className("ag-name")).toHaveText("Claude Code")
          .expect(Locator.className("ag-label")).toHaveText(label)
      }))
  }

  it.effect("ends the session from stackdiff after asking", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewWith({ _tag: "Waiting" }))
        .click(HtmlLocator.role("button", { name: /End the session/ }))
        .expect(HtmlLocator.role("heading", { name: "End the session with Claude Code?" })).toExist()
        .click(HtmlLocator.role("button", { name: /^End session/ }))
        .expectExact(EndSession.make({ change: { branch: "feature", base: "main", head } }))
        .resolve(EndSession, AgentSessionMessage.SucceededEnd())
    }))

  it.effect("End session is off while it ends: a second click or ⌘↵ ends nothing more, and a failure says why", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      const end = EndSession.make({ change: { branch: "feature", base: "main", head } })
      const ending = HtmlLocator.role("button", { name: /^Ending…/ })
      s.loaded("change", viewWith({ _tag: "Waiting" }))
        .click(HtmlLocator.role("button", { name: /End the session/ }))
        .click(HtmlLocator.role("button", { name: /^End session/ }))
        .expectExact(end)
        .keepPending(end)
        .expect(ending).toHaveAttribute("aria-busy", "true")
        .expect(ending).toHaveAttribute("aria-disabled", "true")
        .click(ending)
        .expectIgnored()
        .keydown(ending, "Enter", { meta: true })
        .expectHandled()
        .resolve(EndSession, AgentSessionMessage.FailedWrite({ failure: "Unsaved" }))
        .expect(HtmlLocator.role("alert")).toHaveText("Couldn't end the session. Try again.")
        .expect(HtmlLocator.role("button", { name: /^End session/ })).toExist()
    }))

  it.effect("offers no end once the session has ended", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", viewWith({ _tag: "Ended" }))
        .expect(HtmlLocator.role("button", { name: /End the session/ })).toHaveCount(0)
    }))
})
