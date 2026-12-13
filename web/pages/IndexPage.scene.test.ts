import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Router } from "effect/ui"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommentId, CommitSha, ContentHash, FilePath } from "../../src/domain/ids"
import type { ChangeView } from "../../src/domain/view"
import { AppNavigation } from "../routes"
import { IndexPageNoDeps } from "./IndexPage"

const empty: ChangeView = {
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head: CommitSha.make("0123456789abcdef"),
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
  prs: [],
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "show" },
  lastVisit: null
}

const first = {
  id: ChunkId.make("file:a.ts"),
  hash: ContentHash.make("hash-a"),
  num: 1,
  title: "a.ts",
  summary: null,
  dependsOn: [],
  files: [{ _tag: "Added" as const, path: FilePath.make("a.ts"), adds: 1, dels: 0 }],
  adds: 1,
  review: { _tag: "Unreviewed" as const },
  dels: 0
}

describe("IndexPage", () => {
  it.effect("opens the first chunk in place of the index", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(IndexPageNoDeps, {})
      s.loaded("change", { ...empty, chunks: [first], totals: { files: 1, adds: 1, dels: 0 } })
        .expectExact(AppNavigation.Chunk.replace({ params: { id: first.id } }))
        .resolve(Router.Replace, "navigated")
    }))

  it.effect("lands on the first chunk left to approve when you come back (S-07)", () =>
    Effect.gen(function*() {
      const approved = { ...first, review: { _tag: "Approved" as const } }
      const second = { ...first, id: ChunkId.make("file:b.ts"), num: 2, title: "b.ts" }
      const s = yield* HtmlScene.make(IndexPageNoDeps, {})
      s.loaded("change", { ...empty, chunks: [approved, second], totals: { files: 2, adds: 2, dels: 0 } })
        .expectExact(AppNavigation.Chunk.replace({ params: { id: second.id } }))
        .resolve(Router.Replace, "navigated")
    }))

  it.effect("says there is nothing to review when the diff is empty", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(IndexPageNoDeps, {})
      s.loaded("change", empty)
        .expectExact()
        .expect(HtmlLocator.role("heading", { name: "Nothing to review" })).toExist()
        .expect(Locator.className("empty-body")).toHaveText("No changes between main and 0123456.")
    }))

  it.effect("lands on the first chunk with open comments, before an unreviewed one (S-24)", () =>
    Effect.gen(function*() {
      const second = { ...first, id: ChunkId.make("file:b.ts"), num: 2, title: "b.ts" }
      const comment = {
        id: CommentId.make("c1"),
        chunk: second.id,
        path: FilePath.make("b.ts"),
        range: { side: "new", start: 1, end: 1 } as const,
        commit: CommitSha.make("head"),
        lines: ["x"],
        body: "nit",
        createdAt: 0,
        replies: [],
        unsent: false,
        deletable: false,
        fixedIn: [],
        fixes: [],
        state: { _tag: "Open" as const, place: { chunk: second.id, path: FilePath.make("b.ts"), range: { side: "new", start: 1, end: 1 } as const } }
      }
      const s = yield* HtmlScene.make(IndexPageNoDeps, {})
      s.loaded("change", { ...empty, chunks: [first, second], comments: [comment], totals: { files: 2, adds: 2, dels: 0 } })
        .expectExact(AppNavigation.Chunk.replace({ params: { id: second.id } }))
        .resolve(Router.Replace, "navigated")
    }))

  it.effect("lands on the Overview on first open when the plan has one (S-06)", () =>
    Effect.gen(function*() {
      const overview = { headline: "How it fits", paragraph: "", wiring: { nodes: [], edges: [] }, handoffs: [] }
      const s = yield* HtmlScene.make(IndexPageNoDeps, {})
      s.loaded("change", { ...empty, overview, chunks: [first], totals: { files: 1, adds: 1, dels: 0 } })
        .expectExact(AppNavigation.Overview.replace())
        .resolve(Router.Replace, "navigated")
    }))
})
