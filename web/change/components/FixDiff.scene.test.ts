import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { Modified } from "../../../src/domain/diff"
import { FilePath, ReplyId } from "../../../src/domain/ids"
import { RenderDiff } from "./ChunkDiff"
import { FixDiffNoDeps } from "./FixDiff"

const reply = ReplyId.make("r-fix")
const model = FilePath.make("src/chat-endpoint.model.ts")
const other = FilePath.make("src/chat-type.ts")

const changed = (path: FilePath) => ({
  file: Modified.make({
    path,
    hunks: [{
      oldStart: 41,
      oldLines: 1,
      newStart: 41,
      newLines: 1,
      section: "",
      lines: [
        { kind: "del" as const, text: "if (chat.type !== ChatType.PowerUs) {" },
        { kind: "add" as const, text: "if ([ChatType.PowerUs].includes(chat.type)) {" }
      ]
    }]
  }),
  oldText: "",
  newText: ""
})

const drawn = (file: ReturnType<typeof changed>, layout: "unified" | "split" = "unified") =>
  RenderDiff({ file, layout, selectable: false, annotations: [], selection: null, reveal: null, jump: 0 })

describe("FixDiff", () => {
  it.effect("in a thread, draws only the comment's file, without a header or line picking", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(FixDiffNoDeps, { reply, only: [model], layout: "unified" })
      s.expect(Locator.className("fix-note")).toHaveText("Loading the fix…")
        .loaded("files", [changed(model), changed(other)])
        .expectMount(drawn(changed(model)))
        .expect(Locator.className("chunk-file-diff")).toHaveCount(1)
        .expect(Locator.className("fh")).toHaveCount(0)
    }))

  it.effect("as the whole fix, draws every file under a header that hides it", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(FixDiffNoDeps, { reply, only: null, layout: "split" })
      const header = HtmlLocator.role("button", { name: new RegExp(other) })
      s.loaded("files", [changed(model), changed(other)])
        .expectMount(drawn(changed(model), "split"))
        .expectMount(drawn(changed(other), "split"))
        .expect(Locator.className("fh-path")).toHaveCount(2)
        .click(header)
        .expect(header).toHaveAttribute("aria-expanded", "false")
        .expect(Locator.attr("hidden")).toHaveCount(1)
    }))

  it.effect("says so when the fix changed nothing in the file", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(FixDiffNoDeps, { reply, only: [model], layout: "unified" })
      s.loaded("files", [changed(other)])
        .expect(Locator.className("fix-note")).toHaveText("No code changed.")
    }))
})
