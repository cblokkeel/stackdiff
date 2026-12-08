import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Router } from "effect/ui"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Dialog } from "effect/ui/kit"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommitSha, ContentHash, FilePath } from "../../../src/domain/ids"
import type { ChunkReview } from "../../../src/domain/review"
import type { ChangeView, ChunkSummary } from "../../../src/domain/view"
import { AppNavigation } from "../../routes"
import { ApproveChange, ReviewActionsMessage, ReviewActionsNoDeps, SendComments } from "./ReviewActions"

const chunk = (num: number, review: ChunkReview, hash = `hash-${num}`): ChunkSummary => ({
  id: ChunkId.make(`file:${num}.ts`),
  hash: ContentHash.make(hash),
  num,
  title: `${num}.ts`,
  summary: null,
  dependsOn: [],
  files: [{ _tag: "Modified", path: FilePath.make(`${num}.ts`), adds: 1, dels: 0 }],
  review,
  adds: 1,
  dels: 0
})

const reviewed: ChunkReview = { _tag: "Reviewed" }
const unreviewed: ChunkReview = { _tag: "Unreviewed" }
const a1c9 = CommitSha.make("a1c9e2f0000")
const b7d1 = CommitSha.make("b7d1e000000")

const viewOf = (head: CommitSha, chunks: ReadonlyArray<ChunkSummary>, unsent = 0): ChangeView => ({
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head,
  chunker: { _tag: "PerFile" },
  overview: null,
  chunks,
  totals: { files: chunks.length, adds: chunks.length, dels: 0 },
  progress: { reviewed: chunks.filter((c) => c.review._tag === "Reviewed").length, total: chunks.length },
  review: { _tag: "Unreviewed" },
  comments: [],
  unsent,
  settings: { layout: "unified", whitespace: "show" }
})

const inDialog = (name: RegExp) => Locator.inside(HtmlLocator.role("dialog"), HtmlLocator.role("button", { name }))

const change = (head: CommitSha) => ({ branch: "feature", base: "main", head })
const allReviewed = viewOf(a1c9, [chunk(1, reviewed), chunk(2, reviewed)], 2)

describe("ReviewActions", () => {
  it.effect("S-13: A with every chunk reviewed approves the head on screen at once", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ReviewActionsNoDeps, {})
      s.loaded("change", allReviewed)
        .fireDocument("keydown", { key: "a" })
        .expectExact(ApproveChange.make({ change: change(a1c9), approved: a1c9, summary: null }))
        .resolve(ApproveChange, ReviewActionsMessage.SucceededWrite())
    }))

  it.effect("S-16: S opens the send dialog, and sending carries the summary", () =>
    Effect.gen(function*() {
      const summary = HtmlLocator.role("textbox", { name: "Summary (optional)" })
      const s = yield* HtmlScene.make(ReviewActionsNoDeps, {})
      s.loaded("change", allReviewed)
        .fireDocument("keydown", { key: "s" })
        .expect(HtmlLocator.role("heading", { name: "Send 2 open comments" })).toExist()
        .type(summary, " Two nits ")
        .click(inDialog(/Send comments/))
        .expectExact(SendComments.make({ change: change(a1c9), summary: "Two nits" }))
        .resolve(SendComments, ReviewActionsMessage.SucceededWrite())
        .expect(HtmlLocator.role("heading", { name: "Send 2 open comments" })).toHaveCount(0)
    }))

  it.effect("has no Send button, and ignores S, when every open comment was sent", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ReviewActionsNoDeps, {})
      s.loaded("change", { ...allReviewed, unsent: 0 })
        .expect(HtmlLocator.role("button", { name: /Send comments/ })).toHaveCount(0)
        .fireDocument("keydown", { key: "s" })
        .expectExact()
    }))

  it.effect("S-15: A with chunks unreviewed asks once, listing them", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ReviewActionsNoDeps, {})
      s.loaded("change", viewOf(a1c9, [chunk(1, reviewed), chunk(2, unreviewed), chunk(3, unreviewed)]))
        .fireDocument("keydown", { key: "a" })
        .expect(HtmlLocator.role("heading", { name: "Approve with 2 chunks unreviewed?" })).toExist()
        .expect(HtmlLocator.role("region", { name: "Unreviewed" })).toHaveText(/02.*2\.ts.*03.*3\.ts/)
        .click(inDialog(/^Approve/))
        .expectExact(ApproveChange.make({ change: change(a1c9), approved: a1c9, summary: null }))
        .resolve(ApproveChange, ReviewActionsMessage.SucceededWrite())
    }))

  it.effect("confirms the dialog with ⌘↵ from anywhere inside it", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ReviewActionsNoDeps, {})
      s.loaded("change", viewOf(a1c9, [chunk(1, unreviewed)]))
        .fireDocument("keydown", { key: "a" })
        .keydown(HtmlLocator.role("dialog"), "Enter", { meta: true })
        .expectExact(ApproveChange.make({ change: change(a1c9), approved: a1c9, summary: null }))
        .resolve(ApproveChange, ReviewActionsMessage.SucceededWrite())
    }))

  it.effect("closes the dialog when it asks to close, on Esc or Cancel", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ReviewActionsNoDeps, {})
      s.loaded("change", viewOf(a1c9, [chunk(1, unreviewed)]))
        .fireDocument("keydown", { key: "a" })
        .childEmit(Dialog, "approve", { _tag: "RequestedClose", reason: "escape-key" })
        .expect(HtmlLocator.role("heading", { name: /unreviewed/ })).toHaveCount(0)
    }))

  const opened = viewOf(a1c9, [chunk(1, reviewed), chunk(2, reviewed), chunk(3, reviewed)])
  const moved = viewOf(b7d1, [chunk(1, reviewed), chunk(2, unreviewed, "new-2"), chunk(3, reviewed)])

  it.effect("S-17: after new commits, names the chunks that changed and approves the head you opened anyway", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ReviewActionsNoDeps, {})
      s.loaded("change", opened)
        .loaded("change", moved)
        .fireDocument("keydown", { key: "a" })
        .expect(HtmlLocator.role("heading", { name: "1 chunk changed since you opened this (02)" })).toExist()
        .click(HtmlLocator.role("button", { name: "Approve anyway" }))
        .expectExact(ApproveChange.make({ change: change(b7d1), approved: a1c9, summary: null }))
        .resolve(ApproveChange, ReviewActionsMessage.SucceededWrite())
    }))

  it.effect("S-17: Review the changes goes to the first changed chunk and takes the new head as seen", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ReviewActionsNoDeps, {})
      s.loaded("change", opened)
        .loaded("change", moved)
        .fireDocument("keydown", { key: "a" })
        .click(HtmlLocator.role("button", { name: "Review the changes" }))
        .expectExact(AppNavigation.Chunk.push({ params: { id: ChunkId.make("file:2.ts") } }))
        .resolve(Router.Push, "navigated")
        .fireDocument("keydown", { key: "a" })
        .expect(HtmlLocator.role("heading", { name: "Approve with 1 chunk unreviewed?" })).toExist()
    }))

  it.effect("ignores S and A while typing", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ReviewActionsNoDeps, {})
      s.loaded("change", allReviewed)
        .fireDocument("keydown", { key: "a", editable: true })
        .expectIgnored()
    }))
})
