import { assert, describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { Added, type Hunk, Renamed } from "./diff"
import { CommitSha, ContentHash, FilePath } from "./ids"
import { defaultDiffSettings } from "./review"
import { perFileStack } from "./stack"
import { ChangeView, changeView } from "./view"

const hunk = (lines: Hunk["lines"]): Hunk => ({
  oldStart: 1,
  oldLines: 0,
  newStart: 1,
  newLines: lines.length,
  section: "",
  lines
})

const batch = Added.make({
  path: FilePath.make("src/batch.ts"),
  hunks: [hunk([{ kind: "add", text: "export type WriteBatch = {}" }, { kind: "add", text: "" }])]
})

const commit = Renamed.make({
  from: FilePath.make("src/save.ts"),
  path: FilePath.make("src/commit.ts"),
  similarity: 90,
  hunks: [hunk([{ kind: "del", text: "save()" }, { kind: "add", text: "commit()" }])]
})

const view = changeView({
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("aaa") },
  head: CommitSha.make("bbb"),
  stack: perFileStack({ files: [commit, batch] }),
  marks: [],
  interdiffs: new Map(),
  settings: defaultDiffSettings
})

describe("changeView", () => {
  it("numbers chunks from 1 in stack order", () => {
    assert.deepStrictEqual(view.chunks.map((chunk) => [chunk.num, chunk.title]), [
      [1, "src/batch.ts"],
      [2, "src/commit.ts"]
    ])
  })

  it("summarises each file with its counts, and keeps from only on renames", () => {
    assert.deepStrictEqual(view.chunks.flatMap((chunk) => chunk.files), [
      { _tag: "Added", path: FilePath.make("src/batch.ts"), adds: 2, dels: 0 },
      { _tag: "Renamed", from: FilePath.make("src/save.ts"), path: FilePath.make("src/commit.ts"), adds: 1, dels: 1 }
    ])
  })

  it("adds up the totals", () => {
    assert.deepStrictEqual(view.totals, { files: 2, adds: 3, dels: 1 })
  })

  it("has no chunks and zero totals for an empty diff", () => {
    const empty = changeView({
      ...view,
      stack: perFileStack({ files: [] }),
      marks: [],
      interdiffs: new Map(),
      settings: defaultDiffSettings
    })

    assert.deepStrictEqual([empty.chunks, empty.totals], [[], { files: 0, adds: 0, dels: 0 }])
  })

  it("derives each chunk's review and the progress from the marks", () => {
    const stack = perFileStack({ files: [commit, batch] })
    const [first, second] = stack.chunks
    const head = CommitSha.make("bbb")
    const reviewed = changeView({
      ...view,
      stack,
      marks: [
        { chunk: first!.id, hash: first!.hash, head },
        { chunk: second!.id, hash: ContentHash.make("old"), head: CommitSha.make("aaa1") }
      ],
      interdiffs: new Map([[second!.id, { adds: 1, dels: 1 }]]),
      settings: defaultDiffSettings
    })

    assert.deepStrictEqual(reviewed.chunks.map((chunk) => chunk.review), [
      { _tag: "Reviewed" },
      { _tag: "Changed", since: CommitSha.make("aaa1"), interdiff: { adds: 1, dels: 1 } }
    ])
    assert.deepStrictEqual(reviewed.progress, { reviewed: 1, total: 2 })
  })

  it("round-trips through its schema as JSON", () => {
    const codec = Schema.toCodecJson(ChangeView)
    const decoded = Schema.decodeUnknownSync(codec)(Schema.encodeSync(codec)(view))

    assert.deepStrictEqual(decoded, view)
  })
})
