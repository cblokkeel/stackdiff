import { assert, describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { Added, type Hunk, Renamed } from "./diff"
import type { Comment, CommentState, CommentView, Reply } from "./comments"
import type { ChatEntry } from "./chat"
import { ChunkId, CommentId, CommitSha, ContentHash, FilePath, MessageId, ReplyId, SessionId } from "./ids"
import { defaultDiffSettings, type Page, type ReviewFacts } from "./review"
import { perFileStack } from "./stack"
import {
  ChangeView,
  changeView,
  type ChatLine,
  chatOn,
  fixedElsewhere,
  fromRemovedChunks,
  landing,
  openThreads,
  threadGroups,
  threadLabel
} from "./view"

const noFacts: ReviewFacts = {
  approvals: [],
  comments: [],
  replies: [],
  resolved: [],
  outdated: [],
  handed: [],
  shipped: [],
  pushes: [],
  described: [],
  session: null,
  lastVisit: null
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
  untracked: [],
  stack: perFileStack({ files: [commit, batch] }),
  plan: null,
  facts: noFacts,
  chat: [],
  interdiffs: new Map(),
  places: new Map(),
  fixes: new Map(),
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

  it("derives each chunk's review and the progress from the approvals", () => {
    const stack = perFileStack({ files: [commit, batch] })
    const [first, second] = stack.chunks
    const head = CommitSha.make("bbb")
    const partly = changeView({
      ...input,
      stack,
      facts: {
        ...noFacts,
        approvals: [
          { chunk: first!.id, hash: first!.hash, head },
          { chunk: second!.id, hash: ContentHash.make("old"), head: CommitSha.make("aaa1") }
        ]
      },
      interdiffs: new Map([[second!.id, { adds: 1, dels: 1 }]])
    })

    assert.deepStrictEqual(partly.chunks.map((chunk) => chunk.review), [
      { _tag: "Approved" },
      { _tag: "Changed", since: CommitSha.make("aaa1"), interdiff: { adds: 1, dels: 1 } }
    ])
    assert.deepStrictEqual(partly.progress, { approved: 1, total: 2 })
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
        handed: [{ comment: CommentId.make("c1"), after: 0, head: CommitSha.make("bbb"), toAgentAt: null }]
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

    it("counts open comments not yet sent", () => {
      assert.strictEqual(withComments.unsent, 0)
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
      const approved = { ...view, overview, chunks: view.chunks.map((chunk) => ({ ...chunk, review: { _tag: "Approved" as const } })) }
      const cases: ReadonlyArray<{ name: string; view: ChangeView; lands: Page | undefined }> = [
        { name: "nothing marked or commented yet", view: { ...view, overview }, lands: { _tag: "Overview" } },
        { name: "no overview (per-file or a small change, S-02)", view, lands: { _tag: "Chunk", id: batchChunk!.id } },
        { name: "a chunk approved: coming back (S-07)", view: approved, lands: { _tag: "Chunk", id: batchChunk!.id } },
        { name: "a comment written (S-24)", view: { ...withComments, overview }, lands: { _tag: "Chunk", id: commitChunk!.id } },
        { name: "no chunks", view: { ...view, overview, chunks: [] }, lands: undefined }
      ]
      for (const { name, view, lands } of cases) {
        it(name, () => assert.deepStrictEqual(landing(view), lands))
      }
    })

    describe("S-07: coming back", () => {
      const overview = { headline: "How it fits", paragraph: "", wiring: { nodes: [], edges: [] }, handoffs: [] }
      const approvedOnly = (ids: ReadonlyArray<ChunkId>) =>
        view.chunks.map((chunk) => ({
          ...chunk,
          review: ids.includes(chunk.id) ? { _tag: "Approved" as const } : { _tag: "Unreviewed" as const }
        }))
      const changed = { _tag: "Changed" as const, since: CommitSha.make("aaa"), interdiff: { adds: 1, dels: 0 } }
      const allApproved = approvedOnly([batchChunk!.id, commitChunk!.id])
      const leftOn = (page: Page) => ({ ...view, overview, lastVisit: page })
      const onCommit: Page = { _tag: "Chunk", id: commitChunk!.id }
      const cases: ReadonlyArray<{ name: string; view: ChangeView; lands: Page | undefined }> = [
        {
          name: "visited before but approved nothing: the first chunk to approve, not the Overview",
          view: leftOn({ _tag: "Overview" }),
          lands: { _tag: "Chunk", id: batchChunk!.id }
        },
        {
          name: "a chunk still unapproved: that chunk, wherever you left",
          view: { ...leftOn(onCommit), chunks: approvedOnly([commitChunk!.id]) },
          lands: { _tag: "Chunk", id: batchChunk!.id }
        },
        {
          name: "an approved chunk changed since: that chunk",
          view: { ...leftOn({ _tag: "Chunk", id: batchChunk!.id }), chunks: [allApproved[0]!, { ...allApproved[1]!, review: changed }] },
          lands: onCommit
        },
        { name: "nothing changed: the chunk you left", view: { ...leftOn(onCommit), chunks: allApproved }, lands: onCommit },
        {
          name: "nothing changed and you left on the Overview: the Overview",
          view: { ...leftOn({ _tag: "Overview" }), chunks: allApproved },
          lands: { _tag: "Overview" }
        },
        {
          name: "the chunk you left is gone: the first chunk",
          view: { ...leftOn({ _tag: "Chunk", id: ChunkId.make("gone") }), chunks: allApproved },
          lands: { _tag: "Chunk", id: batchChunk!.id }
        },
        {
          name: "open comments still come first (S-24)",
          view: { ...withComments, overview, lastVisit: { _tag: "Chunk", id: batchChunk!.id }, chunks: allApproved },
          lands: onCommit
        }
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

describe("fixedElsewhere (§10: Addressed in 04 · a1c9e2f)", () => {
  const chunks = ["01", "04", "06"].map((num) => ({ id: ChunkId.make(`chunk-${num}`), num: Number(num) }))
  const [, errors, retry] = chunks
  const fix = CommitSha.make("a1c9e2f")
  const reply = (author: Reply["author"]): Reply => ({
    id: ReplyId.make(`r-${author._tag}`),
    comment: CommentId.make("c1"),
    author,
    body: "",
    createdAt: 0
  })
  const fixReply = reply({ _tag: "Agent", name: "Claude Code", reply: { _tag: "Fix", since: CommitSha.make("sent"), commit: fix } })
  const noteReply = reply({ _tag: "Agent", name: "Claude Code", reply: { _tag: "Note" } })
  const site = { commit: fix, chunk: errors!.id, num: 4 }

  const cases: ReadonlyArray<readonly [string, ReadonlyArray<Reply>, ReadonlyArray<ChunkId>, ReadonlyArray<typeof site>]> = [
    ["the fix changed another chunk: that chunk", [fixReply], [errors!.id], [site]],
    ["the fix changed the comment's chunk and another: the other", [fixReply], [errors!.id, retry!.id], [site]],
    ["the fix changed only the comment's chunk: nothing to point at", [fixReply], [retry!.id], []],
    ["the fix changed no chunk", [fixReply], [], []],
    ["a reply without a commit", [noteReply], [errors!.id], []],
    ["your own reply", [reply({ _tag: "You" })], [errors!.id], []]
  ]

  for (const [name, replies, changed, expected] of cases) {
    it(name, () => {
      assert.deepStrictEqual(fixedElsewhere(replies, retry!.id, new Map([[fixReply.id, { chunks: changed, files: [] }]]), chunks), expected)
    })
  }
})

describe("chatOn (S-10, §12 removed chunks)", () => {
  const [batchChunk, commitChunk] = view.chunks
  const batchPage: Page = { _tag: "Chunk", id: batchChunk!.id }
  const commitPage: Page = { _tag: "Chunk", id: commitChunk!.id }
  const gonePage: Page = { _tag: "Chunk", id: ChunkId.make("gone") }
  const overviewPage: Page = { _tag: "Overview" }
  const overview = { headline: "How it fits", paragraph: "", wiring: { nodes: [], edges: [] }, handoffs: [] }
  const entry = (id: string, on: Page): ChatEntry => ({
    id: MessageId.make(id),
    on,
    author: { _tag: "You" },
    quote: null,
    body: id,
    createdAt: 0
  })
  const chat = [entry("m1", commitPage), entry("m2", gonePage), entry("m3", overviewPage), entry("m4", batchPage)]
  const shown = (lines: ReadonlyArray<ChatLine>) => lines.map((line): readonly [string, string | null] => [line.id, line.from?._tag ?? null])

  const cases: ReadonlyArray<readonly [string, ChangeView, Page, ReadonlyArray<readonly [string, string | null]>]> = [
    ["a chunk shows its own chat only", { ...view, overview, chat }, commitPage, [["m1", null]]],
    ["the Overview shows its chat and a removed chunk's, in time order", { ...view, overview, chat }, overviewPage, [
      ["m2", "Chunk"],
      ["m3", null]
    ]],
    ["without an Overview, chunk 01 holds the removed chunk's chat and the old Overview's", { ...view, chat }, batchPage, [
      ["m2", "Chunk"],
      ["m3", "Overview"],
      ["m4", null]
    ]],
    ["with an Overview, chunk 01 holds only its own", { ...view, overview, chat }, batchPage, [["m4", null]]],
    ["no chat", view, commitPage, []]
  ]

  for (const [name, at, page, expected] of cases) {
    it(name, () => assert.deepStrictEqual(shown(chatOn(at, page)), expected))
  }
})

describe("threadGroups (Threads tab)", () => {
  const [batchChunk, commitChunk] = view.chunks
  const path = FilePath.make("src/commit.ts")
  const range = { side: "new" as const, start: 1, end: 1 }
  const placeIn = (chunk: ChunkId) => ({ chunk, path, range })
  const thread = (id: string, chunk: ChunkId, state: CommentState, unsent = false): CommentView => ({
    id: CommentId.make(id),
    chunk,
    path,
    range,
    commit: CommitSha.make("bbb"),
    lines: ["commit()"],
    body: id,
    createdAt: 0,
    replies: [],
    state,
    unsent,
    deletable: unsent,
    fixedIn: [],
    fixes: []
  })
  const commitId = commitChunk!.id
  const batchId = batchChunk!.id
  const gone = ChunkId.make("gone")
  const at: ChangeView = {
    ...view,
    comments: [
      thread("resolved", commitId, { _tag: "Resolved", place: placeIn(commitId) }),
      thread("outdated", commitId, { _tag: "Outdated" }),
      thread("sent", commitId, { _tag: "Sent", place: placeIn(commitId) }),
      thread("unsent", batchId, { _tag: "Open", place: placeIn(batchId) }, true),
      thread("on a removed chunk", gone, { _tag: "Open", place: placeIn(gone) })
    ]
  }

  it("groups threads by chunk in stack order, open before outdated, resolved apart, a removed chunk's last", () => {
    assert.deepStrictEqual(
      threadGroups(at).map((group) => [group.chunk?.num ?? null, group.open.map((c) => String(c.id)), group.resolved.map((c) => String(c.id))]),
      [
        [1, ["unsent"], []],
        [2, ["sent", "outdated"], ["resolved"]],
        [null, ["on a removed chunk"], []]
      ]
    )
  })

  it("leaves out chunks without threads", () => {
    assert.deepStrictEqual(threadGroups(view), [])
  })

  it("counts open threads: not outdated or resolved ones", () => {
    assert.strictEqual(openThreads(at), 3)
  })

  it("labels each thread by its state, and unsent ones as unsent", () => {
    assert.deepStrictEqual(at.comments.map(threadLabel), ["resolved", "outdated", "sent", "unsent", "open"])
  })
})
