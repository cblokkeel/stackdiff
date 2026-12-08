import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommitSha, ContentHash, FilePath } from "../../../src/domain/ids"
import type { ChunkReview } from "../../../src/domain/review"
import type { ChangeView, ChunkSummary } from "../../../src/domain/view"
import { TopBarNoDeps } from "./TopBar"

const chunk = (num: number, review: ChunkReview): ChunkSummary => ({
  id: ChunkId.make(`file:${num}.ts`),
  hash: ContentHash.make(`hash-${num}`),
  num,
  title: `${num}.ts`,
  files: [{ _tag: "Modified", path: FilePath.make(`${num}.ts`), adds: 1, dels: 0 }],
  review,
  adds: 1,
  dels: 0
})

const chunks = [
  chunk(1, { _tag: "Reviewed" }),
  chunk(2, { _tag: "Unreviewed" }),
  chunk(3, { _tag: "Reviewed" }),
  chunk(4, { _tag: "Changed", since: CommitSha.make("old"), interdiff: null })
]

const view: ChangeView = {
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head: CommitSha.make("0123456789"),
  chunks,
  totals: { files: 4, adds: 4, dels: 0 },
  progress: { reviewed: 2, total: 4 },
  review: { _tag: "Unreviewed" },
  comments: [],
  unsent: 0,
  settings: { layout: "unified", whitespace: "show" }
}

const segment = (state: string) => Locator.and(Locator.className("top-segment"), Locator.attr("data-state", state))

describe("TopBar", () => {
  it.effect("shows progress, with one segment per chunk and the current one marked", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(TopBarNoDeps, { current: chunks[1]!.id })
      s.loaded("change", view)
        .expect(Locator.className("top-progress")).toHaveText("2/4 reviewed")
        .expect(segment("reviewed")).toHaveCount(2)
        .expect(segment("current")).toHaveCount(1)
        .expect(segment("unreviewed")).toHaveCount(1)
    }))
})
