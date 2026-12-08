import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Router } from "effect/ui"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommitSha, ContentHash, FilePath } from "../../../src/domain/ids"
import type { ChunkReview } from "../../../src/domain/review"
import type { ChangeView, ChunkSummary } from "../../../src/domain/view"
import { commentAt } from "../../change/components/testComments"
import { AppNavigation, AppRoute } from "../../routes"
import { ChunkPageMessage, ChunkPageNoDeps, MarkChunk, UnmarkChunk } from "./ChunkPage"

const chunk = (num: number, path: string, review: ChunkReview = { _tag: "Unreviewed" }): ChunkSummary => ({
  id: ChunkId.make(`file:${path}`),
  hash: ContentHash.make(`hash-${num}`),
  num,
  title: path,
  summary: null,
  dependsOn: [],
  files: [{ _tag: "Modified", path: FilePath.make(path), adds: 3, dels: 1 }],
  review,
  adds: 3,
  dels: 1
})

const viewOf = (...chunks: ReadonlyArray<ChunkSummary>): ChangeView => ({
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head: CommitSha.make("head"),
  chunker: { _tag: "PerFile" },
  overview: null,
  chunks,
  totals: { files: chunks.length, adds: 3 * chunks.length, dels: chunks.length },
  progress: { reviewed: chunks.filter((c) => c.review._tag === "Reviewed").length, total: chunks.length },
  review: { _tag: "Unreviewed" },
  comments: [],
  unsent: 0,
  session: null,
  prs: [],
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "show" }
})

const first = chunk(1, "src/a.ts")
const reviewedSecond = chunk(2, "src/b.ts", { _tag: "Reviewed" })
const third = chunk(3, "src/c.ts")
const view = viewOf(first, reviewedSecond, third)

const change = { branch: "feature", base: "main", head: view.head }
const markOf = (target: ChunkSummary) => ({ write: { change, chunk: target.id, hash: target.hash } })

describe("ChunkPage", () => {
  it.effect("shows the plan's summary under the title and links what it relies on (S-09)", () =>
    Effect.gen(function*() {
      const planned = {
        ...third,
        summary: "Retries a failed `commitDraft()`.\nRelies on the batch.",
        dependsOn: [first.id, reviewedSecond.id]
      }
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: planned.id })
      s.loaded("change", viewOf(first, reviewedSecond, planned))
        .expect(Locator.className("chunk-summary")).toHaveText("Retries a failed commitDraft(). Relies on the batch.")
        .expect(Locator.inside(Locator.className("chunk-summary"), Locator.tag("code"))).toHaveText("commitDraft()")
        .expect(HtmlLocator.role("link", { name: "01 src/a.ts" })).toHaveAttribute("href", AppRoute.Chunk.href({ params: { id: first.id } }))
        .expect(Locator.className("chunk-relies")).toHaveText("Relies on 01 src/a.ts · 02 src/b.ts")
    }))

  it.effect("without an Overview, shows comments from removed chunks on the first chunk only (§12)", () =>
    Effect.gen(function*() {
      const region = HtmlLocator.role("region", { name: "Comments from removed chunks" })
      const withGone = { ...view, comments: [commentAt("c-gone", { _tag: "Outdated" })] }
      const onFirst = yield* HtmlScene.make(ChunkPageNoDeps, { id: first.id })
      onFirst.loaded("change", withGone).expect(region).toExist()
      const onThird = yield* HtmlScene.make(ChunkPageNoDeps, { id: third.id })
      onThird.loaded("change", withGone).expect(region).toHaveCount(0)
    }))

  it.effect("shows the chunk's number, title and counts", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: first.id })
      s.loaded("change", viewOf(first))
        .expect(HtmlLocator.role("heading", { name: "src/a.ts" })).toExist()
        .expect(Locator.className("chunk-num")).toHaveText("01/01")
        .expect(Locator.className("chunk-meta")).toHaveText("src/a.ts+3 −1")
    }))

  it.effect("marks the chunk on M at the hash and head on screen, then goes to the next unreviewed chunk", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: first.id })
      s.loaded("change", view)
        .fireDocument("keydown", { key: "m" })
        .expectExact(MarkChunk.make(markOf(first)))
        .resolve(MarkChunk, ChunkPageMessage.SucceededMark())
        .expectExact(AppNavigation.Chunk.push({ params: { id: third.id } }))
        .resolve(Router.Push, "navigated")
    }))

  it.effect("marks the chunk from the Mark reviewed button", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: third.id })
      s.loaded("change", view)
        .click(HtmlLocator.role("button", { name: /Mark reviewed/ }))
        .expectExact(MarkChunk.make(markOf(third)))
        .resolve(MarkChunk, ChunkPageMessage.SucceededMark())
        .expectExact(AppNavigation.Chunk.push({ params: { id: first.id } }))
        .resolve(Router.Push, "navigated")
    }))

  it.effect("unmarks a reviewed chunk on M and stays on it", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: reviewedSecond.id })
      s.loaded("change", view)
        .expect(HtmlLocator.role("button", { name: /Unmark reviewed/ })).toExist()
        .fireDocument("keydown", { key: "m" })
        .expectExact(UnmarkChunk.make({ write: { change, chunk: reviewedSecond.id } }))
        .resolve(UnmarkChunk, ChunkPageMessage.SucceededUnmark())
        .expectExact()
    }))

  it.effect("says so when the mark could not be saved", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: first.id })
      s.loaded("change", view)
        .fireDocument("keydown", { key: "m" })
        .resolve(MarkChunk, ChunkPageMessage.FailedReviewWrite({ failure: "Unsaved" }))
        .expect(HtmlLocator.role("alert")).toHaveText("Couldn't save your review. Press M to try again.")
    }))

  it.effect("says nothing was saved when the branch changed under the mark", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: first.id })
      s.loaded("change", view)
        .fireDocument("keydown", { key: "m" })
        .resolve(MarkChunk, ChunkPageMessage.FailedReviewWrite({ failure: "ChangeMoved" }))
        .expect(HtmlLocator.role("alert")).toHaveText("The branch changed before your review was saved. Nothing was saved.")
    }))

  it.effect("ignores M while typing in a field", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: first.id })
      s.loaded("change", view)
        .fireDocument("keydown", { key: "m", editable: true })
        .expectIgnored()
    }))

  it.effect("links to the next chunk in the stack, naming a changed one", () =>
    Effect.gen(function*() {
      const changed = chunk(2, "src/b.ts", { _tag: "Changed", since: CommitSha.make("old"), interdiff: null })
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: first.id })
      s.loaded("change", viewOf(first, changed))
        .expect(HtmlLocator.role("link", { name: /Next changed: src\/b\.ts/ }))
        .toHaveAttribute("href", AppRoute.Chunk.href({ params: { id: changed.id } }))
    }))

  it.effect("opens a chunk changed since your review on its interdiff, and switches to the full chunk", () =>
    Effect.gen(function*() {
      const changed = chunk(1, "src/a.ts", {
        _tag: "Changed",
        since: CommitSha.make("3e1a9f0aaaa"),
        interdiff: { adds: 1, dels: 1 }
      })
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: changed.id })
      s.loaded("change", viewOf(changed))
        .expect(HtmlLocator.role("status"))
        .toHaveText("Changed since your review. Showing what changed since 3e1a9f0, the commit you reviewed.InterdiffFull chunk")
        .expect(HtmlLocator.role("button", { name: "Interdiff" })).toHaveAttribute("aria-pressed", "true")
        .click(HtmlLocator.role("button", { name: "Full chunk" }))
        .expect(HtmlLocator.role("button", { name: "Full chunk" })).toHaveAttribute("aria-pressed", "true")
    }))

  it.effect("shows the full chunk when the reviewed commit is gone", () =>
    Effect.gen(function*() {
      const changed = chunk(1, "src/a.ts", { _tag: "Changed", since: CommitSha.make("deadbeef00"), interdiff: null })
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: changed.id })
      s.loaded("change", viewOf(changed))
        .expect(HtmlLocator.role("status"))
        .toHaveText("Changed since your review. The commit you reviewed, deadbee, is gone, so this is the full chunk.")
        .expect(HtmlLocator.role("button", { name: "Interdiff" })).toHaveCount(0)
    }))

  it.effect("links to the first chunk when the chunk is gone", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: ChunkId.make("file:src/deleted.ts") })
      s.loaded("change", view)
        .expect(HtmlLocator.role("heading", { name: "This chunk no longer exists" })).toExist()
        .expect(HtmlLocator.role("link", { name: "Go to the first chunk" }))
        .toHaveAttribute("href", AppRoute.Chunk.href({ params: { id: first.id } }))
    }))

  it.effect("says there is nothing to review when the chunk is gone and the diff is empty", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: first.id })
      s.loaded("change", viewOf())
        .expect(HtmlLocator.role("heading", { name: "Nothing to review" })).toExist()
    }))
})
