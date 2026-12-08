import { getSingularPatch } from "@pierre/diffs"
import { assert, describe, it } from "@effect/vitest"
import { Added, Deleted, type FileDiff, type Hunk, lineCounts, Modified, Renamed } from "../../../src/domain/diff"
import { FilePath } from "../../../src/domain/ids"
import { toPatch } from "./patch"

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
