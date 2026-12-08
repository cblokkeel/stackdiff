import { assert, describe, it } from "@effect/vitest"
import { FilePath } from "../../domain/ids"
import { parseDiff } from "./parseDiff"

const modified = `diff --git a/src/frames/commit.ts b/src/frames/commit.ts
index 3f1a2b4..9c8d7e6 100644
--- a/src/frames/commit.ts
+++ b/src/frames/commit.ts
@@ -48,4 +48,5 @@ export async function commitDraft(frameId: string) {
   const draft = await drafts.get(frameId)
-  await frames.write(frameId, draft.html)
--- a line that starts with dashes
+  await db.transaction(async (tx) => {
+  })
 }
`

const added = `diff --git a/src/frames/batch.ts b/src/frames/batch.ts
new file mode 100644
index 0000000..1b2c3d4
--- /dev/null
+++ b/src/frames/batch.ts
@@ -0,0 +1 @@
+export type WriteBatch = {}
\\ No newline at end of file
`

const deleted = `diff --git a/src/frames/flush.ts b/src/frames/flush.ts
deleted file mode 100644
index 5e6f7a8..0000000
--- a/src/frames/flush.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-export const flushNow = () => {}
-export default flushNow
`

const pureRename = `diff --git a/docs/old name.md b/docs/new name.md
similarity index 100%
rename from docs/old name.md
rename to docs/new name.md
`

describe("parseDiff", () => {
  it("reads a modified file, even a deleted line that starts with ---", () => {
    const [file] = parseDiff(modified).files

    assert.strictEqual(file?._tag, "Modified")
    assert.strictEqual(file?.path, "src/frames/commit.ts")
    const hunk = file?.hunks[0]
    assert.strictEqual(hunk?.oldStart, 48)
    assert.strictEqual(hunk?.newLines, 5)
    assert.strictEqual(hunk?.section, "export async function commitDraft(frameId: string) {")
    assert.deepStrictEqual(hunk?.lines.map((line) => line.kind), ["context", "del", "del", "add", "add", "context"])
    assert.strictEqual(hunk?.lines[2]?.text, "-- a line that starts with dashes")
  })

  it("reads an added file and skips the no-newline marker", () => {
    const [file] = parseDiff(added).files

    assert.strictEqual(file?._tag, "Added")
    assert.strictEqual(file?.path, "src/frames/batch.ts")
    assert.deepStrictEqual(file?.hunks[0]?.lines, [{ kind: "add", text: "export type WriteBatch = {}" }])
  })

  it("reads a deleted file under its old path", () => {
    const [file] = parseDiff(deleted).files

    assert.strictEqual(file?._tag, "Deleted")
    assert.strictEqual(file?.path, "src/frames/flush.ts")
    assert.strictEqual(file?.hunks[0]?.lines.length, 2)
  })

  it("reads a rename with no content change, spaces in paths included", () => {
    const [file] = parseDiff(pureRename).files

    assert.deepStrictEqual(file, {
      _tag: "Renamed",
      from: FilePath.make("docs/old name.md"),
      path: FilePath.make("docs/new name.md"),
      similarity: 100,
      hunks: []
    })
  })

  it("reads several files in one diff", () => {
    const files = parseDiff(modified + added + deleted + pureRename).files

    assert.deepStrictEqual(files.map((file) => file._tag), ["Modified", "Added", "Deleted", "Renamed"])
  })

  it("returns no files for empty output", () => {
    assert.deepStrictEqual(parseDiff("").files, [])
  })
})
