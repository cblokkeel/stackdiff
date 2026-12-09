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
  summary: null,
  dependsOn: [],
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
  chunker: { _tag: "PerFile" },
  overview: null,
  chunks,
  totals: { files: 4, adds: 4, dels: 0 },
  progress: { reviewed: 2, total: 4 },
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

  const states: ReadonlyArray<readonly [ChangeView["review"], string]> = [
    [{ _tag: "Unreviewed" }, "Unreviewed"],
    [{ _tag: "ReviewedWithComments", since: CommitSha.make("0123456789") }, "Reviewed with comments"],
    [{ _tag: "Approved", head: CommitSha.make("a1c9e2f000"), openComments: 0 }, "Approved a1c9e2f"],
    [{ _tag: "Approved", head: CommitSha.make("a1c9e2f000"), openComments: 2 }, "Approved a1c9e2f · 2 open comments"]
  ]

  for (const [review, label] of states) {
    it.effect(`shows the review state: ${label}`, () =>
      Effect.gen(function*() {
        const s = yield* HtmlScene.make(TopBarNoDeps, { current: null })
        s.loaded("change", { ...view, review })
          .expect(Locator.className("tag")).toHaveText(label)
      }))
  }
})
