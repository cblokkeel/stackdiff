import { assert, describe, it } from "@effect/vitest"
import { Schema } from "effect"
import {
  type AgentReply,
  type Anchor,
  canDelete,
  chunksChangedBy,
  type Comment,
  commentState,
  type CommentState,
  type CommentView,
  fixedSince,
  fixLink,
  fixPathsOf,
  fixSize,
  type Handed,
  LineRange,
  linesIn,
  needsSend,
  ownerOf,
  type Place,
  placeComment,
  relocate,
  type Reply,
  type Side,
  type Thread,
  unsentFrom
} from "./comments"
import { Added, Deleted, type FileDiff, type Hunk, type Line, Modified, Renamed } from "./diff"
import { ChunkId, CommentId, CommitSha, FilePath, ReplyId } from "./ids"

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

describe("chunksChangedBy (§10: the chunks whose lines a fix commit changed, at head)", () => {
  const other = FilePath.make("src/frames/retry.ts")
  const errors = { id: ChunkId.make("errors"), files: [modified(hunk(10, 10, [" a", "+b", "+c", " d"]))] }
  const retry = { id: ChunkId.make("retry"), files: [Modified.make({ path: other, hunks: [hunk(20, 20, [" x", "+y", " z"])] })] }
  const chunks = [errors, retry]
  const fixIn = (file: FilePath, ...hunks: ReadonlyArray<Hunk>) => ({ files: [Modified.make({ path: file, hunks })] })

  const cases: ReadonlyArray<readonly [string, { files: ReadonlyArray<FileDiff> }, { files: ReadonlyArray<FileDiff> } | null, ReadonlyArray<string>]> = [
    ["the fix is head and adds a line one chunk holds", fixIn(path, hunk(11, 11, ["-b", "+b2"])), null, ["errors"]],
    [
      "the fix touches lines of two chunks: both, in stack order",
      { files: [...fixIn(other, hunk(21, 21, ["-y", "+y2"])).files, ...fixIn(path, hunk(11, 11, ["-b", "+b2"])).files] },
      null,
      ["errors", "retry"]
    ],
    [
      "a later commit moved the fixed line: followed to head",
      fixIn(path, hunk(10, 10, ["-b", "+b2"])),
      fixIn(path, hunk(1, 1, ["+header", " top"])),
      ["errors"]
    ],
    ["a later commit rewrote the fixed line: no chunk", fixIn(path, hunk(11, 11, ["-b", "+b2"])), fixIn(path, hunk(11, 11, ["-b2", "+b3"])), []],
    ["the fix only deletes lines: no chunk", fixIn(path, hunk(11, 11, ["-old"])), null, []],
    ["the fix changes a line no chunk holds", fixIn(path, hunk(40, 40, ["-q", "+q2"])), null, []]
  ]

  for (const [name, fix, sinceFix, expected] of cases) {
    it(name, () => {
      assert.deepStrictEqual(chunksChangedBy(fix, sinceFix, chunks), expected.map((id) => ChunkId.make(id)))
    })
  }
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
    const oneAbove = { files: [modified(hunk(1, 1, ["+x", " y"]))] }
    assert.deepStrictEqual(placeComment(comment, oneAbove, [chunk]), { exact: place(48, 50), near: place(48, 50) })
  })

  it("keeps a comment on lines outside every hunk in the chunk it was written in, while that chunk shows the file", () => {
    const outside = { ...comment, range: { side: "new" as const, start: 20, end: 21 } }
    const elsewhere = { id: ChunkId.make("file:src/frames/batch.ts"), files: [] }

    assert.deepStrictEqual(
      [placeComment(outside, undefined, [chunk]), placeComment(outside, undefined, [{ ...chunk, files: [] }, elsewhere])],
      [{ exact: place(20, 21), near: place(20, 21) }, { exact: null, near: null }]
    )
  })

  it("keeps a comment in the chunk it was written in when another chunk changed its lines, and moves it there once its own chunk drops the file", () => {
    const writer = { id: ChunkId.make("lower-half"), files: [modified(hunk(90, 90, [" x", "+y", " z"]))] }
    const onOthersLines = { ...comment, chunk: writer.id, range: { side: "new" as const, start: 48, end: 50 } }
    const at = (chunkId: ChunkId): Place => ({ chunk: chunkId, path, range: onOthersLines.range })

    assert.deepStrictEqual(
      [placeComment(onOthersLines, undefined, [chunk, writer]), placeComment(onOthersLines, undefined, [chunk, { ...writer, files: [] }])],
      [{ exact: at(writer.id), near: at(writer.id) }, { exact: at(chunk.id), near: at(chunk.id) }]
    )
  })

  it("when a commit replaced its lines, has no exact place but sits at the lines that replaced them", () => {
    const fixed = { ...chunk, files: [modified(hunk(48, 48, [" a", "+b2", " e"]))] }
    const fix = { files: [modified(hunk(48, 48, [" a", "-b", "-c", "-d", "+b2", " e"]))] }
    const written = { ...comment, range: { side: "new" as const, start: 49, end: 51 } }

    assert.deepStrictEqual(placeComment(written, fix, [fixed]), { exact: null, near: place(49, 49) })
  })
})

describe("commentState (section 03, S-37–S-40, R15)", () => {
  const comment = CommentId.make("c1")
  const place: Place = { chunk: ChunkId.make("file:a.ts"), path, range: { side: "new", start: 1, end: 2 } }
  const fix = CommitSha.make("b7d1e00")
  const sent = CommitSha.make("5e0d000")
  const replaced = { place: null, near: { ...place, range: { side: "new" as const, start: 2, end: 2 } }, outdated: true }
  const you: Reply["author"] = { _tag: "You" }
  const agent = (reply: AgentReply): Reply["author"] => ({ _tag: "Agent", name: "Claude Code", reply })
  const reply = (author: Reply["author"], index: number): Reply => ({
    id: ReplyId.make(`r${index}`),
    comment,
    author,
    body: "…",
    createdAt: index
  })
  const thread = (
    authors: ReadonlyArray<Reply["author"]>,
    handed: ReadonlyArray<readonly [after: number, toAgent: boolean]> = [],
    facts: Partial<Pick<Thread, "place" | "near" | "outdated" | "resolved">> = {}
  ): Thread => ({
    place,
    near: place,
    outdated: false,
    resolved: false,
    replies: authors.map(reply),
    handed: handed.map(([after, toAgent]) => ({ comment, after, head: sent, toAgentAt: toAgent ? after : null })),
    ...facts
  })
  const cases: ReadonlyArray<readonly [string, Thread, CommentState, boolean]> = [
    ["written, lines still there", thread([]), { _tag: "Open", place }, true],
    ["lines gone", thread([], [], { place: null }), { _tag: "Outdated" }, false],
    ["lines back after going once: never reopens by itself", thread([], [], { outdated: true }), { _tag: "Outdated" }, false],
    ["resolved, lines there", thread([], [], { resolved: true }), { _tag: "Resolved", place }, false],
    ["resolved, lines gone", thread([], [], { resolved: true, outdated: true }), { _tag: "Resolved", place: null }, false],
    ["sent with no session: still Open, not unsent", thread([], [[0, false]]), { _tag: "Open", place }, false],
    ["your reply after a send with no session: unsent again", thread([you], [[0, false]]), { _tag: "Open", place }, true],
    ["handed to the agent (S-37)", thread([], [[0, true]]), { _tag: "Sent", place }, false],
    ["handed, then its lines changed: stays Sent, at the lines that replaced them", thread([], [[0, true]], replaced), { _tag: "Sent", place: replaced.near }, false],
    ["handed, then its file went: stays Sent, without a line", thread([], [[0, true]], { place: null, near: null, outdated: true }), { _tag: "Sent", place: null }, false],
    ["agent replied with a fix commit (S-39)", thread([agent({ _tag: "Fix", since: sent, commit: fix })], [[0, true]]), { _tag: "Addressed", place, commit: fix }, false],
    ["addressed by a fix that replaced its lines: sits at the fix (stNQwzWqEa)", thread([agent({ _tag: "Fix", since: sent, commit: fix })], [[0, true]], replaced), { _tag: "Addressed", place: replaced.near, commit: fix }, false],
    ["agent asked (S-40)", thread([agent({ _tag: "Question" })], [[0, true]]), { _tag: "Asked", place }, false],
    ["agent replied without a commit: stays Open with its reasoning (S-40)", thread([agent({ _tag: "Note" })], [[0, true]]), { _tag: "Open", place }, false],
    ["you reply on an Addressed thread: Open, goes with the next send", thread([agent({ _tag: "Fix", since: sent, commit: fix }), you], [[0, true]]), { _tag: "Open", place }, true],
    ["reopened after the fix replaced its lines: Open at the fix", thread([agent({ _tag: "Fix", since: sent, commit: fix }), you], [[0, true]], replaced), { _tag: "Open", place: replaced.near }, true],
    ["you answered the agent's question: the answer went out at once", thread([agent({ _tag: "Question" }), you], [[0, true], [2, true]]), { _tag: "Sent", place }, false],
    ["you reply on a Sent thread: Open, goes with the next send (R06)", thread([you], [[0, true]]), { _tag: "Open", place }, true],
    ["reopened then sent again", thread([agent({ _tag: "Fix", since: sent, commit: fix }), you], [[0, true], [2, true]]), { _tag: "Sent", place }, false],
    ["the agent cannot resolve (R15): only your resolve does", thread([agent({ _tag: "Fix", since: sent, commit: fix })], [[0, true]], { resolved: true }), { _tag: "Resolved", place }, false]
  ]

  for (const [name, facts, expected, unsent] of cases) {
    it(name, () => {
      const state = commentState(facts)
      assert.deepStrictEqual([state, needsSend(facts, state)], [expected, unsent])
    })
  }
  const deletions: ReadonlyArray<readonly [string, Thread, boolean]> = [
    ["never sent", thread([you]), true],
    ["resolved before it went anywhere", thread([], [], { resolved: true }), true],
    ["sent with no session: no agent saw it", thread([], [[0, false]]), true],
    ["handed to the agent", thread([], [[0, true]]), false],
    ["handed, then you replied", thread([you], [[0, true]]), false]
  ]

  for (const [name, facts, deletable] of deletions) {
    it(`${deletable ? "deletes" : "keeps"} a comment ${name}`, () => assert.strictEqual(canDelete(facts), deletable))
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

describe("fixedSince (§10: a fix covers what changed since the comment went to the agent)", () => {
  const comment = { id: CommentId.make("c1"), commit: CommitSha.make("written") }
  const other = CommentId.make("c2")
  const handing = (to: CommentId, head: string, toAgentAt: number | null): Handed => ({
    comment: to,
    after: 0,
    head: CommitSha.make(head),
    toAgentAt
  })
  const agentReply = (reply: AgentReply, createdAt: number): Reply => ({
    id: ReplyId.make(`r${createdAt}`),
    comment: other,
    author: { _tag: "Agent", name: "Claude Code", reply },
    body: "…",
    createdAt
  })
  const fixAt = (commit: string, createdAt: number) =>
    agentReply({ _tag: "Fix", since: CommitSha.make("earlier"), commit: CommitSha.make(commit) }, createdAt)
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<Handed>, ReadonlyArray<Reply>, string]> = [
    ["never handed to the agent: since it was written", [], [], "written"],
    ["only sent without a session: since it was written", [handing(comment.id, "sent", null)], [], "written"],
    ["handed: since the snapshot it was handed at", [handing(comment.id, "sent", 10)], [], "sent"],
    ["handed twice: since the last handing", [handing(comment.id, "sent", 10), handing(comment.id, "again", 20)], [], "again"],
    ["another comment's fix after the handing: since that fix", [handing(comment.id, "sent", 10)], [fixAt("fix-1", 15)], "fix-1"],
    ["several fixes after the handing: since the last one", [handing(comment.id, "sent", 10)], [fixAt("fix-1", 15), fixAt("fix-2", 16)], "fix-2"],
    ["a fix before the handing does not count", [handing(comment.id, "sent", 10)], [fixAt("fix-0", 5)], "sent"],
    ["notes and questions do not count", [handing(comment.id, "sent", 10)], [agentReply({ _tag: "Note" }, 15)], "sent"],
    ["another comment's handing does not count", [handing(other, "other", 30), handing(comment.id, "sent", 10)], [], "sent"]
  ]

  for (const [name, handed, replies, expected] of cases) {
    it(name, () => assert.strictEqual(fixedSince(comment, handed, replies), expected))
  }
})

describe("fixSize and fixLink (Show fix: what a fix changed in the comment's file, and elsewhere)", () => {
  const reply = ReplyId.make("r1")
  const other = FilePath.make("src/frames/other.ts")
  const inFile = modified(hunk(41, 41, ["-if (chat.type !== ChatType.PowerUs) {", "+if ([...].includes(chat.type)) {", "+  keep()"]))
  const elsewhere = Modified.make({ path: other, hunks: [hunk(1, 1, ["+x"])] })
  const renamedHere = Renamed.make({ from: path, path: other, similarity: 90, hunks: [hunk(1, 1, ["-a", "+b"])] })
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<FileDiff>, ReturnType<typeof fixLink>]> = [
    ["no files: no code changed", [], { _tag: "NoChange" }],
    ["only the comment's file: its counts, no whole fix", [inFile], { _tag: "InFile", adds: 2, dels: 1, whole: null }],
    ["the comment's file and another: its counts and the whole fix", [inFile, elsewhere], {
      _tag: "InFile",
      adds: 2,
      dels: 1,
      whole: 2
    }],
    ["only another file: the whole fix", [elsewhere], { _tag: "Elsewhere", files: 1 }],
    ["the comment's file renamed: still its file", [renamedHere], { _tag: "InFile", adds: 1, dels: 1, whole: null }]
  ]

  for (const [name, files, expected] of cases) {
    it(name, () => assert.deepStrictEqual(fixLink(fixSize(reply, files, [path])), expected))
  }

  it("counts the files of the whole fix and those outside the comment's file", () =>
    assert.deepStrictEqual(fixSize(reply, [inFile, elsewhere], [path]), { reply, adds: 2, dels: 1, files: 2, elsewhere: 1 }))
})

const viewOf = (id: string, unsent: boolean, state: CommentState): CommentView => ({
  id: CommentId.make(id),
  chunk: ChunkId.make("a"),
  path,
  range: { side: "new", start: 1, end: 1 },
  commit: CommitSha.make("written"),
  lines: ["a"],
  body: "…",
  createdAt: 0,
  replies: [],
  state,
  unsent,
  deletable: false,
  fixedIn: [],
  fixes: []
})

const placeIn = (chunk: string, file = path): Place => ({
  chunk: ChunkId.make(chunk),
  path: file,
  range: { side: "new", start: 1, end: 1 }
})

describe("fixPathsOf", () => {
  it("is the path the comment was written on, and the path its lines moved to", () => {
    const moved = FilePath.make("src/frames/moved.ts")
    assert.deepStrictEqual(
      [
        fixPathsOf(viewOf("c1", false, { _tag: "Open", place: placeIn("a") })),
        fixPathsOf(viewOf("c2", false, { _tag: "Open", place: placeIn("a", moved) })),
        fixPathsOf(viewOf("c3", false, { _tag: "Outdated" }))
      ],
      [[path], [path, moved], [path]]
    )
  })
})

describe("unsentFrom (Send all, or Send from this chunk)", () => {
  const comments = [
    viewOf("a1", true, { _tag: "Open", place: placeIn("a") }),
    viewOf("a2", false, { _tag: "Sent", place: placeIn("a") }),
    viewOf("b1", true, { _tag: "Open", place: placeIn("b") }),
    viewOf("written-in-a", true, { _tag: "Open", place: placeIn("b") })
  ]
  const ids = (chunk: string | null) =>
    unsentFrom(comments, chunk === null ? null : ChunkId.make(chunk)).map((comment) => comment.id)

  it("takes every unsent comment without a chunk", () => assert.deepStrictEqual(ids(null), ["a1", "b1", "written-in-a"]))

  it("takes only the unsent comments shown in the chunk", () =>
    assert.deepStrictEqual([ids("a"), ids("b"), ids("c")], [["a1"], ["b1", "written-in-a"], []]))
})
