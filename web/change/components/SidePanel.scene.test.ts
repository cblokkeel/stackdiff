import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import type { CommentView } from "../../../src/domain/comments"
import { ChunkId, CommitSha, ContentHash } from "../../../src/domain/ids"
import type { Page } from "../../../src/domain/review"
import type { ChangeView, ChunkSummary } from "../../../src/domain/view"
import { AppRoute, linesHref } from "../../routes"
import { JumpTo, JumpToMessage } from "./JumpTo"
import { ResolvedShown } from "./ResolvedShown"
import { SidePanelNoDeps } from "./SidePanel"
import { commentAt, commitChunk, commitPath, openAt } from "./testComments"

const chunk = (num: number, id: ChunkId, title: string): ChunkSummary => ({
  id,
  hash: ContentHash.make(`hash-${num}`),
  num,
  title,
  summary: null,
  dependsOn: [],
  files: [],
  review: { _tag: "Unreviewed" },
  adds: 1,
  dels: 0
})

const batchChunk = ChunkId.make("file:src/frames/batch.ts")

const viewWith = (comments: ReadonlyArray<CommentView>): ChangeView => ({
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head: CommitSha.make("a1c9e2f"),
  untracked: [],
  chunker: { _tag: "PerFile" },
  overview: null,
  chunks: [chunk(1, batchChunk, "src/frames/batch.ts"), chunk(2, commitChunk, "src/frames/commit.ts")],
  totals: { files: 2, adds: 2, dels: 0 },
  progress: { approved: 0, total: 2 },
  comments,
  unsent: comments.filter((comment) => comment.unsent).length,
  chat: [],
  session: null,
  prs: [],
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "show" },
  lastVisit: null
})

const page: Page = { _tag: "Chunk", id: batchChunk }
const open = { ...openAt("c1", 41, 43), body: "why not keep the enum check?\nIt guarded nulls." }
const unsent = { ...openAt("c2", 12, 12), unsent: true, body: "Retry on conflict" }
const resolved = commentAt("c3", { _tag: "Resolved", place: null })
const outdated = commentAt("c4", { _tag: "Outdated" })
const threadsTab = HtmlLocator.role("tab", { name: /Threads/ })
const opened = HtmlScene.make(SidePanelNoDeps, { page }).pipe(Effect.map((s) => s.shared(ResolvedShown, false)))
const rows = Locator.className("thread-row")

describe("SidePanel", () => {
  it.effect("shows Chat first, with the open thread count on the Threads tab", () =>
    Effect.gen(function*() {
      const s = yield* opened
      s.loaded("change", viewWith([open, unsent, resolved, outdated]))
        .expect(HtmlLocator.role("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true")
        .expect(threadsTab).toHaveText("Threads2")
        .expect(rows).toHaveCount(0)
    }))

  it.effect("lists threads by chunk, open first, outdated marked, and links each to its lines", () =>
    Effect.gen(function*() {
      const s = yield* opened
      s.loaded("change", viewWith([outdated, open, unsent, resolved]))
        .click(threadsTab)
        .expect(threadsTab).toHaveAttribute("aria-selected", "true")
        .expect(Locator.className("threads-chunk")).toHaveText("02src/frames/commit.ts")
        .expect(Locator.className("threads-rows")).toHaveText(
          "●commit.ts:41–43open“why not keep the enum check?”"
            + "●commit.ts:12unsent“Retry on conflict”"
            + "●commit.ts:2–3outdated“VersionConflict should carry frameId”"
        )
        .expect(HtmlLocator.role("link", { name: /commit\.ts:41–43/ }))
        .toHaveAttribute("href", linesHref(commitChunk, { path: commitPath, range: open.range }))
        .expect(HtmlLocator.role("link", { name: /outdated/ })).toHaveAttribute("href", AppRoute.Chunk.href({ params: { id: commitChunk } }))
    }))

  it.effect("asks the page to show a thread's card on every click, even the same thread twice", () =>
    Effect.gen(function*() {
      const link = HtmlLocator.role("link", { name: /commit\.ts:41–43/ })
      const picked = JumpToMessage.PickedThread({ thread: open.id, place: { chunk: commitChunk, path: commitPath, range: open.range } })
      const s = yield* opened
      s.loaded("change", viewWith([open]))
        .click(threadsTab)
        .click(link)
        .sent(JumpTo, picked)
        .click(link)
        .sent(JumpTo, picked)
    }))

  it.effect("sends a thread whose code changed to its card too, and says the code changed", () =>
    Effect.gen(function*() {
      const link = HtmlLocator.role("link", { name: /commit\.ts:2–3/ })
      const s = yield* opened
      s.loaded("change", viewWith([resolved]))
        .click(threadsTab)
        .shared(ResolvedShown, true)
        .expect(Locator.className("thread-row-changed")).toHaveText("code changed")
        .expect(link).toHaveAttribute("href", AppRoute.Chunk.href({ params: { id: commitChunk } }))
        .click(link)
        .sent(JumpTo, JumpToMessage.PickedThread({ thread: resolved.id, place: null }))
    }))

  it.effect("hides resolved threads until you switch on Show resolved at the top, then shows them in their chunk", () =>
    Effect.gen(function*() {
      const s = yield* opened
      const toggle = HtmlLocator.role("switch", { name: "Show resolved" })
      s.loaded("change", viewWith([open, resolved]))
        .click(threadsTab)
        .expect(Locator.className("threads")).toHaveText(/^Show resolved · 102/)
        .expect(rows).toHaveCount(1)
        .expect(toggle).toHaveAttribute("aria-checked", "false")
        .click(toggle)
        .expectExact(ResolvedShown.set(true))
        .resolve(ResolvedShown.set(true), Component.noop)
        .shared(ResolvedShown, true)
        .expect(toggle).toHaveAttribute("aria-checked", "true")
        .expect(Locator.className("threads")).toHaveText(/^Show resolved · 102/)
        .expect(Locator.className("threads-rows")).toHaveText(
          "●commit.ts:41–43open“why not keep the enum check?”✓commit.ts:2–3resolved“VersionConflict should carry frameId”code changed"
        )
    }))

  it.effect("says how to start a thread when there is none", () =>
    Effect.gen(function*() {
      const s = yield* opened
      s.loaded("change", viewWith([]))
        .click(threadsTab)
        .expect(threadsTab).toHaveText("Threads0")
        .expect(Locator.className("threads-empty")).toHaveText("No threads yet. Select lines in the diff to comment on them.")
    }))
})
