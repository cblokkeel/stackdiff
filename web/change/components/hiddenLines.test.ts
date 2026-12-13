import { assert, describe, it } from "@effect/vitest"
import { Modified } from "../../../src/domain/diff"
import { FilePath } from "../../../src/domain/ids"
import { expansionFor, type FileLine, revealedLines, sameExpansion } from "./hiddenLines"
import { toPierreDiff } from "./patch"

const lines = (count: number, changed: ReadonlyArray<number>) =>
  Array.from({ length: count }, (_, index) => changed.includes(index + 1) ? `line ${index + 1} changed` : `line ${index + 1}`)

const fileWith = (count: number, changed: ReadonlyArray<number>) =>
  toPierreDiff({
    file: Modified.make({
      path: FilePath.make("src/long.ts"),
      hunks: changed.map((line) => ({
        oldStart: line,
        oldLines: 1,
        newStart: line,
        newLines: 1,
        section: "",
        lines: [{ kind: "del", text: `line ${line}` }, { kind: "add", text: `line ${line} changed` }]
      }))
    }),
    oldText: `${lines(count, []).join("\n")}\n`,
    newText: `${lines(count, changed).join("\n")}\n`
  })

const onNew = (...numbers: ReadonlyArray<number>): ReadonlyArray<FileLine> => numbers.map((line) => ({ side: "new", line }))

const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, offset) => from + offset)

describe("hidden lines", () => {
  const diff = fileWith(60, [10, 40])

  it("names the lines each opened part of a gap shows", () => {
    const expanded = new Map([[0, { fromStart: 0, fromEnd: 3 }], [1, { fromStart: 2, fromEnd: 2 }], [2, { fromStart: 5, fromEnd: 0 }]])

    assert.deepStrictEqual(revealedLines(diff, expanded), onNew(7, 8, 9, 11, 12, 38, 39, 41, 42, 43, 44, 45))
  })

  it("opens a gap fully when every line in it was shown", () => {
    assert.deepStrictEqual(revealedLines(diff, new Map([[1, { fromStart: 100, fromEnd: 100 }]])), onNew(...span(11, 39)))
  })

  it("opens the same parts again from the lines they showed", () => {
    const expanded = new Map([[0, { fromStart: 0, fromEnd: 3 }], [1, { fromStart: 2, fromEnd: 2 }], [2, { fromStart: 5, fromEnd: 0 }]])

    assert.deepStrictEqual(expansionFor(diff, revealedLines(diff, expanded)), expanded)
  })

  it("keeps lines shown when a new change lands in their gap", () => {
    const shown = revealedLines(diff, new Map([[1, { fromStart: 5, fromEnd: 0 }]]))
    const edited = fileWith(60, [10, 30, 40])

    assert.deepStrictEqual(revealedLines(edited, expansionFor(edited, shown)), shown)
  })

  it("opens a gap from its nearer end to reach a line in the middle", () => {
    assert.deepStrictEqual(
      [expansionFor(diff, onNew(14)), expansionFor(diff, onNew(35))],
      [new Map([[1, { fromStart: 4, fromEnd: 0 }]]), new Map([[1, { fromStart: 0, fromEnd: 5 }]])]
    )
  })

  it("opens the gap after the last hunk from its top, the only end pierre opens there", () => {
    assert.deepStrictEqual(
      [expansionFor(diff, onNew(43)), expansionFor(diff, onNew(58))],
      [new Map([[2, { fromStart: 3, fromEnd: 0 }]]), new Map([[2, { fromStart: 18, fromEnd: 0 }]])]
    )
  })

  it("reaches a line of the old file", () => {
    assert.deepStrictEqual(expansionFor(diff, [{ side: "old", line: 50 }]), new Map([[2, { fromStart: 10, fromEnd: 0 }]]))
  })
})

describe("sameExpansion (a jump to lines already shown needs no redraw)", () => {
  it("is the same when every gap opens the same lines", () =>
    assert.deepStrictEqual(
      [
        sameExpansion(new Map([[0, { fromStart: 3, fromEnd: 0 }]]), new Map([[0, { fromStart: 3, fromEnd: 0 }]])),
        sameExpansion(new Map([[0, { fromStart: 3, fromEnd: 0 }]]), new Map([[0, { fromStart: 4, fromEnd: 0 }]])),
        sameExpansion(new Map([[0, { fromStart: 3, fromEnd: 0 }]]), new Map([[1, { fromStart: 3, fromEnd: 0 }]])),
        sameExpansion(new Map(), new Map([[0, { fromStart: 1, fromEnd: 0 }]]))
      ],
      [true, false, false, false]
    ))
})
