import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { ShowAfter, ShowAfterMessage, WaitToShow } from "./ShowAfter"

describe("ShowAfter", () => {
  it.effect("keeps its content's space but hides it until the wait is over, so a fast load never flashes it", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ShowAfter, { millis: 150 }, { slots: (h) => ({ body: h.p("Loading") }) })
      s.expectExact(WaitToShow.make({ millis: 150 }))
        .expect(Locator.className("show-after")).toHaveAttribute("data-shown", "false")
        .expect(Locator.text("Loading")).toExist()
        .resolve(WaitToShow, ShowAfterMessage.Waited())
        .expect(Locator.className("show-after")).toHaveAttribute("data-shown", "true")
    }))
})
