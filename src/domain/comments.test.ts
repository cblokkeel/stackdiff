import { assert, describe, it } from "@effect/vitest"
import { Schema } from "effect"
import {
  type Anchor,
  type Comment,
  commentState,
  type CommentState,
  LineRange,
  linesIn,
  ownerOf,
  type Place,
  placeComment,
  relocate,
  type Side
} from "./comments"
import { Added, Deleted, type FileDiff, type Hunk, type Line, Modified, Renamed } from "./diff"
import { ChunkId, CommentId, CommitSha, FilePath } from "./ids"

const path = FilePath.make("src/frames/commit.ts")

const kinds = { " ": "context", "+": "add", "-": "del" } as const

const hunk = (oldStart: number, newStart: number, rows: ReadonlyArray<string>): Hunk => {
  const lines: Array<Line> = rows.map((row) => ({ kind: kinds[row[0] as keyof typeof kinds], text: row.slice(1) }))
  const oldLines = lines.filter((line) => line.kind !== "add").length
  const newLines = lines.filter((line) => line.kind !== "del").length
  return { oldStart, oldLines, newStart, newLines, section: "", lines }
}

const at = (side: Side, start: number, end: number, file = path): Anchor => ({ path: file, range: { side, start, end } })

const modified = (...hunks: ReadonlyArray<Hunk>) => Modified.make({ path, hunks })

describe("relocate (R05: a range follows its lines from the commit it was written at to now)", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<FileDiff>, Anchor | null]> = [
    ["file untouched: same lines", [], at("new", 53, 55)],
    ["two lines added above: shifted down by two", [modified(hunk(10, 10, [" a", "+b", "+c", " d"]))], at("new", 55, 57)],
    ["a line removed above: shifted up by one", [modified(hunk(10, 10, [" a", "-b", " c"]))], at("new", 52, 54)],
    ["lines added below: unchanged", [modified(hunk(70, 70, [" a", "+b"]))], at("new", 53, 55)],
    ["context around the range only: unchanged", [modified(hunk(52, 52, [" x", " a", " b", " c", "+new"]))], at("new", 53, 55)],
    ["an anchored line edited: outdated", [modified(hunk(53, 53, [" a", "-b", "+b2", " c"]))], null],
    ["an anchored line deleted: outdated", [modified(hunk(53, 53, [" a", "-b", " c"]))], null],
    ["a line inserted inside the range: outdated", [modified(hunk(53, 53, [" a", "+x", " b", " c"]))], null],
    ["a line inserted right above the range: shifted", [modified(hunk(52, 52, [" w", "+x", " a", " b", " c"]))], at("new", 54, 56)],
    ["an insertion hunk with no old lines above: shifted", [modified(hunk(9, 10, ["+x"]))], at("new", 54, 56)],
    ["a deletion hunk with no new lines above: shifted", [modified(hunk(4, 3, ["-x", "-y"]))], at("new", 51, 53)],
    ["the file deleted: outdated", [Deleted.make({ path, hunks: [] })], null],
    [
      "the file renamed with lines added above: new path, shifted",
      [Renamed.make({ from: path, path: FilePath.make("src/frames/atomic.ts"), similarity: 95, hunks: [hunk(1, 1, ["+x", " a"])] })],
      at("new", 54, 56, FilePath.make("src/frames/atomic.ts"))
    ],
    ["another file changed: unchanged", [Modified.make({ path: FilePath.make("src/other.ts"), hunks: [hunk(1, 1, ["+x"])] })], at("new", 53, 55)]
  ]

  for (const [name, files, expected] of cases) {
    it(name, () => {
      assert.deepStrictEqual(relocate(at("new", 53, 55), { files }), expected)
    })
  }

  it("moves an old-side range the same way, through a diff between two bases", () => {
    const rebased = { files: [modified(hunk(0, 1, ["+header"]))] }
    assert.deepStrictEqual(relocate(at("old", 12, 14), rebased), at("old", 13, 15))
  })
})

const removal = Deleted.make({ path: FilePath.make("src/frames/legacyFlush.ts"), hunks: [hunk(1, 0, ["-a", "-b", "-c"])] })
const edit = modified(hunk(48, 48, [" const draft", "-await frames.write()", "+await db.transaction()", "+  lock()", " return"]))

describe("linesIn (S-11: a comment's range lies in one hunk of its chunk)", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<FileDiff>, Anchor, ReadonlyArray<string> | null]> = [
    ["added lines", [edit], at("new", 49, 50), ["await db.transaction()", "  lock()"]],
    ["context and added lines", [edit], at("new", 48, 49), ["const draft", "await db.transaction()"]],
    ["a deleted line, on the old side", [edit], at("old", 49, 49), ["await frames.write()"]],
    [
      "a deleted file's lines, on the old side",
      [removal],
      at("old", 1, 2, FilePath.make("src/frames/legacyFlush.ts")),
      ["a", "b"]
    ],
    ["past the end of the hunk", [edit], at("new", 50, 52), null],
    ["a deleted line asked on the new side", [removal], at("new", 1, 1, FilePath.make("src/frames/legacyFlush.ts")), null],
    ["a file the chunk doesn't have", [edit], at("new", 49, 49, FilePath.make("src/other.ts")), null]
  ]

  for (const [name, files, anchor, expected] of cases) {
    it(name, () => {
      assert.deepStrictEqual(linesIn(files, anchor), expected)
    })
  }

  it("finds the chunk that owns a range now", () => {
    const chunks = [
      { id: ChunkId.make("file:src/frames/legacyFlush.ts"), files: [removal] },
      { id: ChunkId.make("file:src/frames/commit.ts"), files: [edit] }
    ]
    assert.deepStrictEqual(
      [ownerOf(chunks, at("new", 49, 50)), ownerOf(chunks, at("new", 70, 71))],
      [ChunkId.make("file:src/frames/commit.ts"), undefined]
    )
  })
})

describe("placeComment", () => {
  const chunk = { id: ChunkId.make("file:src/frames/commit.ts"), files: [modified(hunk(48, 48, [" a", "+b", "+c", "+d", " e"]))] }
  const comment: Comment = {
    id: CommentId.make("c1"),
    chunk: chunk.id,
    path,
    range: { side: "new", start: 47, end: 49 },
    commit: CommitSha.make("a1c9e2f"),
    lines: ["z", "a", "b"],
    body: "Why throw here?",
    createdAt: 0
  }
  const place = (start: number, end: number): Place => ({ chunk: chunk.id, path, range: { side: "new", start, end } })

  it("places a comment where its lines are now, in the chunk that holds them", () => {
    const twoAbove = { files: [modified(hunk(1, 1, ["+x", " y"]))] }
    assert.deepStrictEqual(placeComment(comment, twoAbove, [chunk]), place(48, 50))
  })

  it("gives no place when the lines left every chunk's hunks", () => {
    assert.deepStrictEqual(placeComment({ ...comment, range: { side: "new", start: 20, end: 21 } }, undefined, [chunk]), null)
  })
})

describe("commentState", () => {
  const id = CommentId.make("c1")
  const place: Place = { chunk: ChunkId.make("file:a.ts"), path, range: { side: "new", start: 1, end: 2 } }
  const none = new Set<CommentId>()
  const only = new Set([id])
  const cases: ReadonlyArray<readonly [string, Place | null, ReadonlySet<CommentId>, ReadonlySet<CommentId>, CommentState]> = [
    ["lines still there", place, none, none, { _tag: "Open", place }],
    ["lines gone", null, none, none, { _tag: "Outdated" }],
    ["lines back after going once: never reopens by itself", place, none, only, { _tag: "Outdated" }],
    ["resolved, lines there", place, only, none, { _tag: "Resolved", place }],
    ["resolved, lines gone", null, only, only, { _tag: "Resolved", place: null }]
  ]

  for (const [name, placed, resolved, outdated, expected] of cases) {
    it(name, () => {
      assert.deepStrictEqual(commentState(id, placed, { resolved, outdated }), expected)
    })
  }
})

describe("LineRange", () => {
  it("refuses a range that ends before it starts, or a line 0", () => {
    const decode = Schema.decodeUnknownOption(LineRange)
    assert.deepStrictEqual(
      [decode({ side: "new", start: 5, end: 4 })._tag, decode({ side: "new", start: 0, end: 1 })._tag],
      ["None", "None"]
    )
  })
})

it("keeps an added file's lines on the new side", () => {
  const added = Added.make({ path, hunks: [hunk(0, 1, ["+a", "+b"])] })
  assert.deepStrictEqual(linesIn([added], at("new", 1, 2)), ["a", "b"])
})
