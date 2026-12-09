import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommitSha, ContentHash, FilePath } from "../../../src/domain/ids"
import type { Overview } from "../../../src/domain/plan"
import { type ChangeView, changeAt, type ChunkSummary } from "../../../src/domain/view"
import { commentAt } from "../../change/components/testComments"
import { DrawWiring, toMermaid } from "../../change/components/WiringDiagram"
import { RecordVisit } from "../../change/services/RecordVisit"
import { OverviewPageNoDeps } from "./OverviewPage"

const chunk = (num: number, id: string, approved = false): ChunkSummary => ({
  id: ChunkId.make(id),
  hash: ContentHash.make(`hash-${id}`),
  num,
  title: id,
  summary: null,
  dependsOn: [],
  files: [{ _tag: "Added", path: FilePath.make(`${id}.ts`), adds: 1, dels: 0 }],
  review: approved ? { _tag: "Approved" } : { _tag: "Unreviewed" },
  adds: 1,
  dels: 0
})

const overview: Overview = {
  headline: "How a frame write is committed",
  paragraph: "The writer queues a `WriteBatch` and commits it.",
  wiring: {
    nodes: [
      { id: "write", kind: "chunk", chunk: ChunkId.make("writer"), name: "write()" },
      { id: "store", kind: "outside", name: "store" }
    ],
    edges: [{ from: "write", to: "store" }]
  },
  handoffs: [{ symbol: "WriteBatch", from: ChunkId.make("batch"), to: [ChunkId.make("commit"), ChunkId.make("writer")], note: "Passed on." }]
}

const view: ChangeView = {
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head: CommitSha.make("head"),
  chunker: { _tag: "Plan", agent: "Claude Code" },
  overview,
  chunks: [chunk(1, "batch", true), chunk(2, "commit"), chunk(3, "writer")],
  totals: { files: 3, adds: 3, dels: 0 },
  progress: { approved: 1, total: 3 },
  review: { _tag: "Unreviewed" },
  comments: [],
  unsent: 0,
  chat: [],
  session: null,
  prs: [],
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "show" },
  lastVisit: null
}

const numberOf = (id: ChunkId) => ({ batch: "01", commit: "02", writer: "03" } as Record<string, string>)[id] ?? "not in the stack"

const opened = (shown: ChangeView) =>
  Effect.map(HtmlScene.make(OverviewPageNoDeps, {}), (s) =>
    s.loaded("change", shown)
      .expectExact(RecordVisit.make({ write: { change: changeAt(shown), page: { _tag: "Overview" } } }))
      .resolve(RecordVisit, Component.noop))

describe("OverviewPage (S-06)", () => {
  it.effect("shows the headline, the paragraph, the write path and the handoffs from the plan", () =>
    Effect.gen(function*() {
      const s = yield* opened(view)
      s
        .expectMount(DrawWiring({ source: toMermaid(overview.wiring, numberOf) }))
        .expect(HtmlLocator.role("heading", { name: "How a frame write is committed" })).toExist()
        .expect(Locator.inside(Locator.className("overview-paragraph"), Locator.tag("code"))).toHaveText("WriteBatch")
        .expect(Locator.className("ho-sym")).toHaveText("WriteBatch")
        .expect(Locator.className("ho-from")).toHaveText("01")
        .expect(Locator.className("ho-to")).toHaveText("02 · 03")
    }))

  it.effect("continues with the first chunk left to approve", () =>
    Effect.gen(function*() {
      const s = yield* opened(view)
      s
        .expectMount(DrawWiring({ source: toMermaid(overview.wiring, numberOf) }))
        .expect(HtmlLocator.role("link", { name: /Continue with chunk 02/ })).toHaveAttribute("href", "/chunk/commit")
    }))

  it.effect("says which chunks left the stack, and keeps comments from removed chunks reachable (§12)", () =>
    Effect.gen(function*() {
      const gone = { ...commentAt("c-gone", { _tag: "Outdated" }), chunk: ChunkId.make("retry-commit") }
      const s = yield* opened({ ...view, chunks: view.chunks.slice(0, 2), comments: [gone] })
      const writerGone = (id: ChunkId) => id === "writer" ? "not in the stack" : numberOf(id)
      s
        .expectMount(DrawWiring({ source: toMermaid(overview.wiring, writerGone) }))
        .expect(Locator.className("ho-to")).toHaveText("02 · not in the stack")
        .expect(HtmlLocator.role("heading", { name: "from removed chunk retry-commit" })).toExist()
      const fromRetry = s.get(HtmlLocator.role("region", { name: "From removed chunk retry-commit" }))
      assert.deepStrictEqual(fromRetry.children?.flatMap((child) => "key" in child ? [child.key] : []), ["c-gone"])
    }))

  it.effect("says there is no overview when the plan has none", () =>
    Effect.gen(function*() {
      const s = yield* opened({ ...view, overview: null })
      s
        .expect(HtmlLocator.role("heading", { name: "No overview for this change" })).toExist()
    }))
})
