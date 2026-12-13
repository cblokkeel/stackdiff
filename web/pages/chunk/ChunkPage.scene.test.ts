import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Component, Router } from "effect/ui"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommentId, CommitSha, ContentHash, FilePath, PrNumber, ReplyId } from "../../../src/domain/ids"
import type { ChunkReview } from "../../../src/domain/review"
import type { PrView } from "../../../src/domain/ship"
import { type ChangeView, changeAt, type ChunkSummary } from "../../../src/domain/view"
import { commentAt } from "../../change/components/testComments"
import { RecordVisit } from "../../change/services/RecordVisit"
import { AppNavigation, AppRoute } from "../../routes"
import { ApproveChunk, ChunkPageMessage, ChunkPageNoDeps, UnapproveChunk } from "./ChunkPage"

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
  untracked: [],
  chunker: { _tag: "PerFile" },
  overview: null,
  chunks,
  totals: { files: chunks.length, adds: 3 * chunks.length, dels: chunks.length },
  progress: { approved: chunks.filter((c) => c.review._tag === "Approved").length, total: chunks.length },
  comments: [],
  unsent: 0,
  chat: [],
  session: null,
  prs: [],
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "show" },
  lastVisit: null
})

const first = chunk(1, "src/a.ts")
const approvedSecond = chunk(2, "src/b.ts", { _tag: "Approved" })
const third = chunk(3, "src/c.ts")
const view = viewOf(first, approvedSecond, third)

const change = { branch: "feature", base: "main", head: view.head }
const approvalOf = (target: ChunkSummary) => ({ write: { change, chunk: target.id, hash: target.hash } })

const opened = (id: ChunkId, shown: ChangeView, fix: ReplyId | null = null) =>
  Effect.map(HtmlScene.make(ChunkPageNoDeps, { id, shown: null, fix }), (s) =>
    s.loaded("change", shown)
      .expectExact(RecordVisit.make({ write: { change: changeAt(shown), page: { _tag: "Chunk", id } } }))
      .resolve(RecordVisit, Component.noop))

describe("ChunkPage", () => {
  it.effect("S-07: records the visit once, not on every new view", () =>
    Effect.gen(function*() {
      const s = yield* opened(first.id, view)
      s.loaded("change", viewOf(first, third))
        .expect(Locator.className("chunk-num")).toHaveText("01/02")
    }))

  it.effect("keeps the same diff on screen when the chunk's code changes, so the page keeps its scroll", () =>
    Effect.gen(function*() {
      const edited = { ...first, hash: ContentHash.make("hash-edited") }
      const s = yield* opened(first.id, view)
      s.loaded("change", { ...viewOf(edited, approvedSecond, third), head: CommitSha.make("moved") })
      const diff = s.get(Locator.tag("article")).children?.find((child) => "key" in child)
      assert.deepInclude(diff, { key: first.id })
      assert.strictEqual(diff?.props?.["hash"], edited.hash)
    }))

  it.effect("Whole fix: shows every file of the fix under a bar that leads back to the chunk", () =>
    Effect.gen(function*() {
      const fixReply = ReplyId.make("r-fix")
      const fixed = {
        ...commentAt("c1", { _tag: "Addressed", place: null, commit: CommitSha.make("fix") }, { side: "new", start: 41, end: 41 }),
        replies: [{
          id: fixReply,
          comment: CommentId.make("c1"),
          author: { _tag: "Agent" as const, name: "Claude", reply: { _tag: "Fix" as const, since: CommitSha.make("sent"), commit: CommitSha.make("fix") } },
          body: "Kept the enum",
          createdAt: 0
        }]
      }
      const s = yield* opened(first.id, { ...view, comments: [fixed] }, fixReply)
      s.expect(HtmlLocator.role("status")).toHaveText("Fix for your comment on line 41·Back to chunk")
        .expect(HtmlLocator.role("link", { name: "Back to chunk" })).toHaveAttribute("href", AppRoute.Chunk.href({ params: { id: first.id } }))
        .expect(HtmlLocator.role("button", { name: /^Approve/ })).toHaveCount(0)
      const diff = s.get(Locator.tag("article")).children?.find((child) => "key" in child && child.key === `whole ${fixReply}`)
      assert.deepStrictEqual(diff?.props, { reply: fixReply, only: null, layout: "unified" })
    }))

  it.effect("Whole fix: says so when the fix is gone from the review", () =>
    Effect.gen(function*() {
      const s = yield* opened(first.id, view, ReplyId.make("gone"))
      s.expect(HtmlLocator.role("status")).toHaveText("This fix is no longer in the review·Back to chunk")
    }))

  it.effect("offers to send this chunk's own comments next to Approve", () =>
    Effect.gen(function*() {
      const s = yield* opened(first.id, view)
      const send = s.get(Locator.className("chunk-actions")).children?.find((child) => "key" in child && child.key === "send-chunk")
      assert.deepStrictEqual(send?.props, { chunk: first.id })
    }))

  it.effect("shows the plan's summary under the title and links what it relies on (S-09)", () =>
    Effect.gen(function*() {
      const planned = {
        ...third,
        summary: "Retries a failed `commitDraft()`.\nRelies on the batch.",
        dependsOn: [first.id, approvedSecond.id]
      }
      const s = yield* opened(planned.id, viewOf(first, approvedSecond, planned))
      s
        .expect(Locator.className("chunk-summary")).toHaveText("Retries a failed commitDraft(). Relies on the batch.")
        .expect(Locator.inside(Locator.className("chunk-summary"), Locator.tag("code"))).toHaveText("commitDraft()")
        .expect(HtmlLocator.role("link", { name: "01 src/a.ts" })).toHaveAttribute("href", AppRoute.Chunk.href({ params: { id: first.id } }))
        .expect(Locator.className("chunk-relies")).toHaveText("Relies on 01 src/a.ts · 02 src/b.ts")
    }))

  it.effect("without an Overview, shows comments from removed chunks on the first chunk only (§12)", () =>
    Effect.gen(function*() {
      const region = HtmlLocator.role("region", { name: "Comments from removed chunks" })
      const withGone = { ...view, comments: [commentAt("c-gone", { _tag: "Outdated" })] }
      const onFirst = yield* opened(first.id, withGone)
      onFirst.expect(region).toExist()
      const onThird = yield* opened(third.id, withGone)
      onThird.expect(region).toHaveCount(0)
    }))

  it.effect("shows the chunk's number, title, file count and line counts", () =>
    Effect.gen(function*() {
      const s = yield* opened(first.id, viewOf(first))
      s
        .expect(HtmlLocator.role("heading", { name: "src/a.ts" })).toExist()
        .expect(Locator.className("chunk-num")).toHaveText("01/01")
        .expect(Locator.className("chunk-meta")).toHaveText("1 file+3 −1")
    }))

  it.effect("links the chunk's PR in a new tab, at the link stored when it opened", () =>
    Effect.gen(function*() {
      const shipped: PrView = {
        number: PrNumber.make(30218),
        url: "https://app.graphite.com/github/pr/acme/frames/30218",
        head: "feature-a",
        commit: CommitSha.make("c"),
        chunk: first.id,
        status: { _tag: "Draft" },
        unreachable: null,
        next: { _tag: "None" },
        described: false
      }
      const pr = HtmlLocator.role("link", { name: "PR #30218" })
      const s = yield* opened(first.id, { ...viewOf(first, third), prs: [shipped] })
      s
        .expect(pr).toHaveAttribute("href", shipped.url)
        .expect(pr).toHaveAttribute("target", "_blank")
        .expect(pr).toHaveAttribute("title", "Open PR #30218 in Graphite")
        .expect(Locator.className("chunk-meta")).toHaveText("1 file+3 −1PR #30218 ↗")
    }))

  it.effect("shows no PR link on a chunk that is in no PR", () =>
    Effect.gen(function*() {
      const s = yield* opened(first.id, viewOf(first))
      s.expect(Locator.className("pr-link")).toHaveCount(0)
    }))

  it.effect("approves the chunk on A at the hash and head on screen, then goes to the next chunk to approve", () =>
    Effect.gen(function*() {
      const s = yield* opened(first.id, view)
      s
        .fireDocument("keydown", { key: "a" })
        .expectExact(ApproveChunk.make(approvalOf(first)))
        .resolve(ApproveChunk, ChunkPageMessage.SucceededApprove())
        .expectExact(AppNavigation.Chunk.push({ params: { id: third.id } }))
        .resolve(Router.Push, "navigated")
    }))

  it.effect("approves the chunk from the Approve button", () =>
    Effect.gen(function*() {
      const s = yield* opened(third.id, view)
      s
        .click(HtmlLocator.role("button", { name: /^Approve/ }))
        .expectExact(ApproveChunk.make(approvalOf(third)))
        .resolve(ApproveChunk, ChunkPageMessage.SucceededApprove())
        .expectExact(AppNavigation.Chunk.push({ params: { id: first.id } }))
        .resolve(Router.Push, "navigated")
    }))

  it.effect("unapproves an approved chunk on A and stays on it", () =>
    Effect.gen(function*() {
      const s = yield* opened(approvedSecond.id, view)
      s
        .expect(HtmlLocator.role("button", { name: /Unapprove/ })).toExist()
        .fireDocument("keydown", { key: "a" })
        .expectExact(UnapproveChunk.make({ write: { change, chunk: approvedSecond.id } }))
        .resolve(UnapproveChunk, ChunkPageMessage.SucceededUnapprove())
        .expectExact()
    }))

  it.effect("says so when the approval could not be saved", () =>
    Effect.gen(function*() {
      const s = yield* opened(first.id, view)
      s
        .fireDocument("keydown", { key: "a" })
        .resolve(ApproveChunk, ChunkPageMessage.FailedApprove({ failure: "Unsaved" }))
        .expect(HtmlLocator.role("alert")).toHaveText("Couldn't save your approval. Press A to try again.")
    }))

  it.effect("says nothing was saved when the branch changed under the approval", () =>
    Effect.gen(function*() {
      const s = yield* opened(first.id, view)
      s
        .fireDocument("keydown", { key: "a" })
        .resolve(ApproveChunk, ChunkPageMessage.FailedApprove({ failure: "ChangeMoved" }))
        .expect(HtmlLocator.role("alert")).toHaveText("The branch changed before your approval was saved. Nothing was saved.")
    }))

  it.effect("ignores A while typing in a field", () =>
    Effect.gen(function*() {
      const s = yield* opened(first.id, view)
      s
        .fireDocument("keydown", { key: "a", editable: true })
        .expectIgnored()
    }))

  it.effect("turns Approve off once every chunk is in a merged PR (S-19)", () =>
    Effect.gen(function*() {
      const s = yield* opened(first.id, { ...view, verdict: { _tag: "Locked", reason: "#1290 merged" } })
      s
        .expect(HtmlLocator.role("button", { name: /^Approve/ }))
        .toHaveAttribute("title", "#1290 merged: the review is read-only")
        .fireDocument("keydown", { key: "a" })
        .expectExact()
    }))

  it.effect("links to the next chunk in the stack, naming a changed one", () =>
    Effect.gen(function*() {
      const changed = chunk(2, "src/b.ts", { _tag: "Changed", since: CommitSha.make("old"), interdiff: null })
      const s = yield* opened(first.id, viewOf(first, changed))
      s
        .expect(HtmlLocator.role("link", { name: /Next changed: src\/b\.ts/ }))
        .toHaveAttribute("href", AppRoute.Chunk.href({ params: { id: changed.id } }))
    }))

  it.effect("opens a chunk changed since you approved it on its interdiff, and switches to the full chunk", () =>
    Effect.gen(function*() {
      const changed = chunk(1, "src/a.ts", {
        _tag: "Changed",
        since: CommitSha.make("3e1a9f0aaaa"),
        interdiff: { adds: 1, dels: 1 }
      })
      const s = yield* opened(changed.id, viewOf(changed))
      s
        .expect(HtmlLocator.role("status"))
        .toHaveText("Changed since you approved · +1 −1Show the full chunk")
        .click(HtmlLocator.role("button", { name: "Show the full chunk" }))
        .expect(HtmlLocator.role("button", { name: "Show only what changed" })).toExist()
        .click(HtmlLocator.role("button", { name: "Show only what changed" }))
        .expect(HtmlLocator.role("button", { name: "Show the full chunk" })).toExist()
    }))

  it.effect("flags a whitespace-only change it could not carry over, and shows that whitespace even while whitespace is hidden", () =>
    Effect.gen(function*() {
      const spaced = chunk(1, "deploy/config.yaml", { _tag: "Changed", since: CommitSha.make("3e1a9f0aaaa"), interdiff: { adds: 0, dels: 0 } })
      const hidden = { ...viewOf(spaced, third), settings: { layout: "unified", whitespace: "hide" } } as const
      const s = yield* opened(spaced.id, hidden)
      s.expect(HtmlLocator.role("status")).toHaveText(
        "Whitespace changed since you approved · it can matter in this chunk's filesShow the full chunk"
      )
      const diffProps = () => s.get(Locator.tag("article")).children?.find((child) => "key" in child)?.props
      assert.deepInclude(diffProps(), { since: "3e1a9f0aaaa", whitespace: "show" })
      s.click(HtmlLocator.role("button", { name: "Show the full chunk" }))
      assert.deepInclude(diffProps(), { since: null, whitespace: "hide" })
    }))

  it.effect("shows the full chunk when the approved commit is gone", () =>
    Effect.gen(function*() {
      const changed = chunk(1, "src/a.ts", { _tag: "Changed", since: CommitSha.make("deadbeef00"), interdiff: null })
      const s = yield* opened(changed.id, viewOf(changed))
      s
        .expect(HtmlLocator.role("status"))
        .toHaveText("Changed since you approved · the commit you approved, deadbee, is gone, so this is the full chunk")
        .expect(HtmlLocator.role("button", { name: /Show/ })).toHaveCount(0)
    }))

  it.effect("links to the first chunk when the chunk is gone", () =>
    Effect.gen(function*() {
      const s = yield* opened(ChunkId.make("file:src/deleted.ts"), view)
      s
        .expect(HtmlLocator.role("heading", { name: "This chunk no longer exists" })).toExist()
        .expect(HtmlLocator.role("link", { name: "Go to the first chunk" }))
        .toHaveAttribute("href", AppRoute.Chunk.href({ params: { id: first.id } }))
    }))

  it.effect("says there is nothing to review when the chunk is gone and the diff is empty", () =>
    Effect.gen(function*() {
      const s = yield* opened(first.id, viewOf())
      s
        .expect(HtmlLocator.role("heading", { name: "Nothing to review" })).toExist()
    }))
})
