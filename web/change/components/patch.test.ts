import { getSharedHighlighter, getSingularPatch, renderDiffWithHighlighter } from "@pierre/diffs"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Added, Deleted, type FileDiff, type Hunk, lineCounts, Modified, Renamed, textLines } from "../../../src/domain/diff"
import { FilePath } from "../../../src/domain/ids"
import { alignOld, toPatch, toPierreDiff } from "./patch"
import { syntaxTheme } from "./syntaxTheme"

const hunk = (oldStart: number, newStart: number, section: string, lines: Hunk["lines"]): Hunk => ({
  oldStart,
  oldLines: lines.filter((line) => line.kind !== "add").length,
  newStart,
  newLines: lines.filter((line) => line.kind !== "del").length,
  section,
  lines
})

const added = Added.make({
  path: FilePath.make("src/batch.ts"),
  hunks: [hunk(0, 1, "", [{ kind: "add", text: "export type WriteBatch = {}" }, { kind: "add", text: "" }])]
})

const deleted = Deleted.make({
  path: FilePath.make("src/flush.ts"),
  hunks: [hunk(1, 0, "", [{ kind: "del", text: "flush()" }])]
})

const modified = Modified.make({
  path: FilePath.make("src/commit.ts"),
  hunks: [
    hunk(3, 3, "export async function commitDraft(frameId: string)", [
      { kind: "context", text: "  const draft = await drafts.get(frameId)" },
      { kind: "del", text: "  await frames.write(frameId, draft.html)" },
      { kind: "add", text: "  await db.transaction(async (tx) => {" },
      { kind: "add", text: "  })" }
    ]),
    hunk(40, 41, "", [{ kind: "context", text: "}" }, { kind: "add", text: "// end" }])
  ]
})

const renamed = Renamed.make({
  from: FilePath.make("src/save.ts"),
  path: FilePath.make("src/store/save.ts"),
  similarity: 90,
  hunks: [hunk(1, 1, "", [{ kind: "del", text: "save()" }, { kind: "add", text: "store()" }])]
})

const movedOnly = Renamed.make({ from: FilePath.make("a.ts"), path: FilePath.make("b.ts"), similarity: 100, hunks: [] })

const parsed = (file: FileDiff) => {
  const patch = getSingularPatch(toPatch(file))
  return {
    name: patch.name,
    prevName: patch.prevName,
    type: patch.type,
    hunks: patch.hunks.map((h) => [h.deletionStart, h.deletionCount, h.additionStart, h.additionCount, h.hunkContext]),
    adds: patch.hunks.reduce((sum, h) => sum + h.additionLines, 0),
    dels: patch.hunks.reduce((sum, h) => sum + h.deletionLines, 0)
  }
}

const expected = (file: FileDiff, type: ReturnType<typeof parsed>["type"]) => ({
  name: file.path,
  prevName: file._tag === "Renamed" ? file.from : undefined,
  type,
  hunks: file.hunks.map((h) => [h.oldStart, h.oldLines, h.newStart, h.newLines, h.section === "" ? undefined : h.section]),
  ...lineCounts([file])
})

describe("toPatch", () => {
  const cases = [
    ["an added file", added, "new"],
    ["a deleted file", deleted, "deleted"],
    ["a modified file with two hunks", modified, "change"],
    ["a renamed and edited file", renamed, "rename-changed"],
    ["a file moved without edits", movedOnly, "rename-pure"]
  ] as const

  for (const [name, file, type] of cases) {
    it(`gives a patch that reads back as ${name}`, () => {
      assert.deepStrictEqual(parsed(file), expected(file, type))
    })
  }
})

const classLines = [
  "export class Chats {",
  "  private readonly cache = new Map<string, Chat>()",
  "",
  "  public async load(",
  "    id: string",
  "  ): Promise<Chat | null> {",
  "    if (id == null) {",
  "      return null",
  "    }",
  "    return this.cache.get(id) ?? null",
  "  }",
  "}"
]

const bottomOfClass = Added.make({
  path: FilePath.make("src/chats.ts"),
  hunks: [hunk(0, 4, "", classLines.slice(3).map((text) => ({ kind: "add", text })))]
})

const colorOf = (word: string, line: unknown): string | undefined => {
  const spans = (line as { children: ReadonlyArray<{ properties: { style: string }; children: ReadonlyArray<{ value: string }> }> }).children
  return spans.find((span) => span.children[0]?.value.trim() === word)?.properties.style
}

describe("toPierreDiff", () => {
  it.effect("highlights a hunk that starts inside a class as code inside that class", () =>
    Effect.gen(function*() {
      const highlighter = yield* Effect.promise(() =>
        getSharedHighlighter({ themes: [syntaxTheme], langs: ["typescript"], preferredHighlighter: "shiki-js" })
      )
      const diff = toPierreDiff({ file: bottomOfClass, oldText: "", newText: `${classLines.join("\n")}\n` })
      const { code } = renderDiffWithHighlighter(diff, highlighter, {
        theme: syntaxTheme,
        useTokenTransformer: false,
        tokenizeMaxLineLength: 1000,
        lineDiffType: "none",
        maxLineDiffLength: 1000
      })
      const ifLine = code.additionLines[classLines.indexOf("    if (id == null) {")]

      assert.include(colorOf("if", ifLine), "syntax-keyword")
    }), 30_000)
})

describe("alignOld", () => {
  const numbered = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`)
  const textOf = (lines: ReadonlyArray<string>) => `${lines.join("\n")}\n`
  const base = numbered("b", 12)
  const head = [...base.slice(0, 2), "n3", ...base.slice(3, 6), "x1", "x2", ...base.slice(6, 9), "n12", ...base.slice(10)]
  const changeAt = (oldStart: number, newStart: number) =>
    hunk(oldStart, newStart, "", [{ kind: "del", text: base[oldStart - 1]! }, { kind: "add", text: head[newStart - 1]! }])
  const path = FilePath.make("src/a.ts")

  it("keeps the old text as it is when every gap has the same length on both sides", () => {
    const whole = { file: Modified.make({ path, hunks: [changeAt(3, 3)] }), oldText: textOf(base), newText: textOf(base.toSpliced(2, 1, "n3")) }
    const aligned = alignOld(whole)

    assert.deepStrictEqual([aligned.chunkFile, aligned.filled, aligned.pierreLineOf.get(10)], [whole, false, 10])
  })

  it("fills a gap another chunk changed with the new lines, so both sides of every gap have one length, and maps the old lines it kept", () => {
    const split = { file: Modified.make({ path, hunks: [changeAt(3, 3), changeAt(10, 12)] }), oldText: textOf(base), newText: textOf(head) }
    const aligned = alignOld(split)
    const diff = toPierreDiff(aligned.chunkFile)

    assert.deepStrictEqual(textLines(aligned.chunkFile.oldText), ["b1", "b2", "b3", ...head.slice(3, 11), "b10", "b11", "b12"])
    assert.deepStrictEqual(aligned.chunkFile.file.hunks.map((at) => at.oldStart), [3, 12])
    assert.deepStrictEqual([...aligned.baseLineOf], [[1, 1], [2, 2], [3, 3], [12, 10], [13, 11], [14, 12]])
    assert.deepStrictEqual([diff.hunks[1]?.collapsedBefore, diff.deletionLines[11]?.trim()], [8, "b10"])
  })
})
