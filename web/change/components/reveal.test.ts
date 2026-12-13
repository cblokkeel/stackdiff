import { assert, describe, it } from "@effect/vitest"
import type { LineRange } from "../../../src/domain/comments"
import { nextReveal, type Revealed } from "./reveal"

const lines = (start: number, end = start): LineRange => ({ side: "new", start, end })

describe("nextReveal (which lines a file scrolls to)", () => {
  const cases: ReadonlyArray<readonly [string, Revealed | null, LineRange | null, number, Revealed | null]> = [
    ["first lines to show", null, lines(4), 0, { range: lines(4), jump: 0 }],
    ["nothing to show", { range: lines(4), jump: 0 }, null, 0, null],
    ["the same lines on a re-render: stays where you scrolled", { range: lines(4), jump: 1 }, lines(4), 1, null],
    ["other lines", { range: lines(4), jump: 1 }, lines(9), 1, { range: lines(9), jump: 1 }],
    ["a new jump to the same lines: scrolls back", { range: lines(4), jump: 1 }, lines(4), 2, { range: lines(4), jump: 2 }],
    ["old-side lines with the same numbers", { range: lines(4), jump: 1 }, { side: "old", start: 4, end: 4 }, 1, {
      range: { side: "old", start: 4, end: 4 },
      jump: 1
    }]
  ]

  for (const [name, revealed, reveal, jump, expected] of cases) {
    it(name, () => assert.deepStrictEqual(nextReveal(revealed, reveal, jump), expected))
  }
})
