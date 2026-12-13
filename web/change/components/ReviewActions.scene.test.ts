import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { CommitSha } from "../../../src/domain/ids"
import type { ChangeView } from "../../../src/domain/view"
import { ReviewActionsNoDeps } from "./ReviewActions"

const view: ChangeView = {
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head: CommitSha.make("a1c9e2f0000"),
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

describe("ReviewActions", () => {
  it.effect("S-19: once the PR merged, says the review is read-only", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ReviewActionsNoDeps, {})
      s.loaded("change", view)
        .expect(Locator.className("ra-locked")).toHaveCount(0)
        .loaded("change", { ...view, verdict: { _tag: "Locked", reason: "#1290 merged" } })
        .expect(Locator.className("ra-locked")).toHaveAttribute("title", "#1290 merged: the review is read-only")
    }))
})
