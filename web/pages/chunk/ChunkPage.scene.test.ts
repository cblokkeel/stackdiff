import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommitSha, ContentHash, FilePath } from "../../../src/domain/ids"
import type { ChangeView } from "../../../src/domain/view"
import { AppRoute } from "../../routes"
import { ChunkPageNoDeps } from "./ChunkPage"

const first = {
  id: ChunkId.make("file:src/a.ts"),
  hash: ContentHash.make("hash-a"),
  num: 1,
  title: "src/a.ts",
  files: [{ _tag: "Modified" as const, path: FilePath.make("src/a.ts"), adds: 3, dels: 1 }],
  adds: 3,
  review: { _tag: "Unreviewed" as const },
  dels: 1
}

const view: ChangeView = {
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head: CommitSha.make("head"),
  chunks: [first],
  totals: { files: 1, adds: 3, dels: 1 },
  progress: { reviewed: 0, total: 1 },
  settings: { layout: "unified", whitespace: "show" }
}

describe("ChunkPage", () => {
  it.effect("shows the chunk's number, title and counts", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkPageNoDeps, { id: first.id })
      s.loaded("change", view)
        .expect(HtmlLocator.role("heading", { name: "src/a.ts" })).toExist()
        .expect(Locator.className("chunk-num")).toHaveText("01/01")
        .expect(Locator.className("chunk-meta")).toHaveText("src/a.ts+3 −1")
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
      s.loaded("change", { ...view, chunks: [], totals: { files: 0, adds: 0, dels: 0 } })
        .expect(HtmlLocator.role("heading", { name: "Nothing to review" })).toExist()
    }))
})
