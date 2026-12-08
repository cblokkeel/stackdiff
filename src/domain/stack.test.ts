import { assert, describe, it } from "@effect/vitest"
import { type FileDiff, type Hunk, lineCounts, Modified, Added } from "./diff"
import { ChunkId, FilePath } from "./ids"
import { chunkHash, perFileStack, type Chunk } from "./stack"

const hunk = (lines: Hunk["lines"]): Hunk => ({
  oldStart: 1,
  oldLines: lines.filter((line) => line.kind !== "add").length,
  newStart: 1,
  newLines: lines.filter((line) => line.kind !== "del").length,
  section: "",
  lines
})

const commit = Modified.make({
  path: FilePath.make("src/frames/commit.ts"),
  hunks: [
    hunk([
      { kind: "context", text: "const draft = await drafts.get(frameId)" },
      { kind: "del", text: "await frames.write(frameId, draft.html)" },
      { kind: "add", text: "await db.transaction(async (tx) => {" },
      { kind: "add", text: "})" }
    ])
  ]
})

const batch = Added.make({
  path: FilePath.make("src/frames/batch.ts"),
  hunks: [hunk([{ kind: "add", text: "export type WriteBatch = {}" }])]
})

describe("perFileStack", () => {
  it("makes one chunk per file, in path order", () => {
    const stack = perFileStack({ files: [commit, batch] })

    assert.deepStrictEqual(
      stack.chunks.map((chunk) => chunk.title),
      ["src/frames/batch.ts", "src/frames/commit.ts"]
    )
  })

  it("puts every hunk in exactly one chunk", () => {
    const files: ReadonlyArray<FileDiff> = [commit, batch]
    const stack = perFileStack({ files })

    const placed = stack.chunks.flatMap((chunk) => chunk.files.flatMap((file) => file.hunks))
    const expected = files.flatMap((file) => file.hunks)

    assert.strictEqual(placed.length, expected.length)
    assert.isTrue(expected.every((h) => placed.filter((p) => p === h).length === 1))
  })

  it("gives each chunk an id that follows its file", () => {
    const first = perFileStack({ files: [commit] })
    const second = perFileStack({ files: [batch, commit] })

    const commitId = (stack: typeof first) => stack.chunks.find((chunk) => chunk.title === commit.path)?.id

    assert.strictEqual(commitId(first), commitId(second))
  })

  it("returns no chunks for an empty diff", () => {
    assert.deepStrictEqual(perFileStack({ files: [] }).chunks, [])
  })
})

describe("lineCounts", () => {
  it("counts added and deleted lines, not context", () => {
    assert.deepStrictEqual(lineCounts([commit, batch]), { adds: 3, dels: 1 })
  })
})

describe("chunkHash", () => {
  const chunkOf = (file: FileDiff): Chunk => ({ id: ChunkId.make("file:any"), title: file.path, files: [file] })
  const shifted = Modified.make({
    ...commit,
    hunks: commit.hunks.map((h) => ({ ...h, oldStart: h.oldStart + 40, newStart: h.newStart + 42 }))
  })

  it("keeps the hash when only line numbers move", () => {
    assert.strictEqual(chunkHash(chunkOf(shifted)), chunkHash(chunkOf(commit)))
  })

  it("changes the hash when a line's text changes", () => {
    const edited = Modified.make({
      ...commit,
      hunks: commit.hunks.map((h) => ({
        ...h,
        lines: h.lines.map((line) => line.text === "})" ? { ...line, text: "});" } : line)
      }))
    })

    assert.notStrictEqual(chunkHash(chunkOf(edited)), chunkHash(chunkOf(commit)))
  })

  it("changes the hash when the path changes", () => {
    const moved = Modified.make({ ...commit, path: FilePath.make("src/frames/save.ts") })

    assert.notStrictEqual(chunkHash(chunkOf(moved)), chunkHash(chunkOf(commit)))
  })
})
