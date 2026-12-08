import { assert, describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { Added, type Hunk, Renamed } from "./diff"
import type { Comment } from "./comments"
import { ChunkId, CommentId, CommitSha, ContentHash, FilePath, SendId, SessionId } from "./ids"
import { defaultDiffSettings, type ReviewFacts } from "./review"
import { perFileStack } from "./stack"
import { ChangeView, changeView, fromRemovedChunks, type Landing, landing } from "./view"

const noFacts: ReviewFacts = {
  marks: [],
  comments: [],
  replies: [],
  resolved: [],
  outdated: [],
  handed: [],
  events: [],
  shipped: [],
  pushes: [],
  session: null
}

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

const input = {
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("aaa") },
  head: CommitSha.make("bbb"),
  stack: perFileStack({ files: [commit, batch] }),
  plan: null,
  content: ContentHash.make("stack"),
  facts: noFacts,
  interdiffs: new Map(),
  places: new Map(),
  presence: { listening: false, returned: null },
  github: new Map(),
  settings: defaultDiffSettings
}
const view = changeView(input)

describe("changeView", () => {
  it("numbers chunks from 1 in stack order", () => {
    assert.deepStrictEqual(view.chunks.map((chunk) => [chunk.num, chunk.title]), [
      [1, "src/batch.ts"],
      [2, "src/commit.ts"]
    ])
  })

  it("counts a file split across chunks once in the totals", () => {
    const [batchChunk] = input.stack.chunks
    const split = changeView({ ...input, stack: { chunks: [batchChunk!, { ...batchChunk!, id: ChunkId.make("other") }] } })
    assert.deepStrictEqual(split.totals, { files: 1, adds: 4, dels: 0 })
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
      ...input,
      stack: perFileStack({ files: [] }),
      plan: null,
      interdiffs: new Map()
    })

    assert.deepStrictEqual([empty.chunks, empty.totals], [[], { files: 0, adds: 0, dels: 0 }])
  })

  it("derives each chunk's review and the progress from the marks", () => {
    const stack = perFileStack({ files: [commit, batch] })
    const [first, second] = stack.chunks
    const head = CommitSha.make("bbb")
    const reviewed = changeView({
      ...input,
      stack,
      facts: {
        ...noFacts,
        marks: [
          { chunk: first!.id, hash: first!.hash, head },
          { chunk: second!.id, hash: ContentHash.make("old"), head: CommitSha.make("aaa1") }
        ]
      },
      interdiffs: new Map([[second!.id, { adds: 1, dels: 1 }]])
    })

    assert.deepStrictEqual(reviewed.chunks.map((chunk) => chunk.review), [
      { _tag: "Reviewed" },
      { _tag: "Changed", since: CommitSha.make("aaa1"), interdiff: { adds: 1, dels: 1 } }
    ])
    assert.deepStrictEqual(reviewed.progress, { reviewed: 1, total: 2 })
  })

  describe("comments", () => {
    const [batchChunk, commitChunk] = view.chunks
    const written = (id: string, chunk: ChunkId): Comment => ({
      id: CommentId.make(id),
      chunk,
      path: FilePath.make("src/commit.ts"),
      range: { side: "new", start: 1, end: 1 },
      commit: CommitSha.make("bbb"),
      lines: ["commit()"],
      body: "Name it commitDraft",
      createdAt: 0
    })
    const placed = (chunk: ChunkId) => ({ chunk, path: FilePath.make("src/commit.ts"), range: written("x", chunk).range })
    const withComments = changeView({
      ...input,
      facts: {
        ...noFacts,
        comments: [written("c1", commitChunk!.id), written("c2", commitChunk!.id), written("c3", commitChunk!.id)],
        resolved: [CommentId.make("c3")],
        handed: [{ comment: CommentId.make("c1"), after: 0, toAgent: false }],
        events: [{ _tag: "Send", id: SendId.make("s1"), head: CommitSha.make("bbb"), content: input.content, summary: null }]
      },
      places: new Map([
        [CommentId.make("c1"), { exact: placed(commitChunk!.id), near: placed(commitChunk!.id) }],
        [CommentId.make("c2"), { exact: null, near: null }],
        [CommentId.make("c3"), { exact: placed(commitChunk!.id), near: placed(commitChunk!.id) }]
      ])
    })

    it("derives each comment's state from its place and facts", () => {
      assert.deepStrictEqual(withComments.comments.map((comment) => comment.state._tag), ["Open", "Outdated", "Resolved"])
    })

    it("counts open comments not yet sent, and the review state", () => {
      assert.deepStrictEqual([withComments.unsent, withComments.review], [0, {
        _tag: "ReviewedWithComments",
        since: CommitSha.make("bbb")
      }])
    })

    it("shows the agent's status only in a session, derived from its log and whether wait runs now", () => {
      const session = { id: SessionId.make("s_7f3a"), agent: "Claude Code", log: [] }
      const listening = changeView({
        ...input,
        facts: { ...noFacts, session },
        presence: { listening: true, returned: null }
      })
      assert.deepStrictEqual([view.session, listening.session], [
        null,
        { id: session.id, agent: "Claude Code", status: { _tag: "Waiting" } }
      ])
    })

    it("S-24: lands on the first chunk with open comments, before an unreviewed one", () => {
      assert.deepStrictEqual([landing(view), landing(withComments)], [
        { _tag: "Chunk", id: batchChunk!.id },
        { _tag: "Chunk", id: commitChunk!.id }
      ])
    })

    it("§12: finds the comments whose chunk left the stack", () => {
      const withoutCommit = { ...withComments, chunks: [batchChunk!] }
      assert.deepStrictEqual(
        [fromRemovedChunks(withComments), fromRemovedChunks(withoutCommit).map((comment) => comment.id)],
        [[], [CommentId.make("c1"), CommentId.make("c2"), CommentId.make("c3")]]
      )
    })

    describe("S-06: first open lands on the Overview when the plan has one", () => {
      const overview = { headline: "How it fits", paragraph: "", wiring: { nodes: [], edges: [] }, handoffs: [] }
      const reviewed = { ...view, overview, chunks: view.chunks.map((chunk) => ({ ...chunk, review: { _tag: "Reviewed" as const } })) }
      const cases: ReadonlyArray<{ name: string; view: ChangeView; lands: Landing | undefined }> = [
        { name: "nothing marked or commented yet", view: { ...view, overview }, lands: { _tag: "Overview" } },
        { name: "no overview (per-file or a small change, S-02)", view, lands: { _tag: "Chunk", id: batchChunk!.id } },
        { name: "a chunk marked: coming back (S-07)", view: reviewed, lands: { _tag: "Chunk", id: batchChunk!.id } },
        { name: "a comment written (S-24)", view: { ...withComments, overview }, lands: { _tag: "Chunk", id: commitChunk!.id } },
        { name: "no chunks", view: { ...view, overview, chunks: [] }, lands: undefined }
      ]
      for (const { name, view, lands } of cases) {
        it(name, () => assert.deepStrictEqual(landing(view), lands))
      }
    })
  })

  it("round-trips through its schema as JSON", () => {
    const codec = Schema.toCodecJson(ChangeView)
    const decoded = Schema.decodeUnknownSync(codec)(Schema.encodeSync(codec)(view))

    assert.deepStrictEqual(decoded, view)
  })
})
