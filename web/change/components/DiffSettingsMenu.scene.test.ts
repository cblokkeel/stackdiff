import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Popover, PopoverEvents } from "effect/ui/kit"
import { CommitSha } from "../../../src/domain/ids"
import type { DiffSettings } from "../../../src/domain/review"
import type { ChangeView } from "../../../src/domain/view"
import { DiffSettingsMenuMessage, DiffSettingsMenuNoDeps, SaveDiffSettings } from "./DiffSettingsMenu"

const viewWith = (settings: DiffSettings): ChangeView => ({
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head: CommitSha.make("head"),
  chunker: { _tag: "PerFile" },
  overview: null,
  chunks: [],
  totals: { files: 0, adds: 0, dels: 0 },
  progress: { reviewed: 0, total: 0 },
  review: { _tag: "Unreviewed" },
  comments: [],
  unsent: 0,
  session: null,
  prs: [],
  verdict: { _tag: "Open" },
  settings,
  lastVisit: null
})

const unified = viewWith({ layout: "unified", whitespace: "show" })
const opened = PopoverEvents.RequestedOpen({ triggerId: null, reason: "trigger-press" })
const trigger = HtmlLocator.role("button", { name: /Diff view/ })

describe("DiffSettingsMenu", () => {
  it.effect("names the current settings on its trigger", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DiffSettingsMenuNoDeps, {})
      s.loaded("change", viewWith({ layout: "split", whitespace: "hide" }))
        .expect(trigger).toHaveText("DiffSplit · no whitespace")
    }))

  it.effect("saves the whole settings value when you pick Split", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DiffSettingsMenuNoDeps, {})
      s.loaded("change", unified)
        .childEmit(Popover, opened)
        .expect(HtmlLocator.role("dialog", { name: "Diff view" })).toExist()
        .click(HtmlLocator.role("button", { name: "Split" }))
        .expectExact(SaveDiffSettings.make({ settings: { layout: "split", whitespace: "show" } }))
        .resolve(SaveDiffSettings, DiffSettingsMenuMessage.SucceededSaveSettings())
    }))

  it.effect("saves hidden whitespace from the switch, keeping the layout", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DiffSettingsMenuNoDeps, {})
      s.loaded("change", viewWith({ layout: "split", whitespace: "show" }))
        .childEmit(Popover, opened)
        .click(HtmlLocator.role("switch", { name: "Hide whitespace" }))
        .expectExact(SaveDiffSettings.make({ settings: { layout: "split", whitespace: "hide" } }))
        .resolve(SaveDiffSettings, DiffSettingsMenuMessage.FailedSaveSettings())
        .expect(HtmlLocator.role("alert")).toHaveText("Couldn't save the diff view.")
    }))
})
