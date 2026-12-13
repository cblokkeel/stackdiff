import { assert, describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { ChunkId, CommentId, CommitSha, EventId, FilePath, MessageId, ReplyId, SessionId } from "./ids"
import {
  agentStatus,
  commentCounts,
  type AgentStatus,
  eventComment,
  eventQuote,
  type LoggedEvent,
  type Presence,
  pending,
  type SessionEvent,
  SessionEventJson,
  type SessionFacts,
  upTo
} from "./session"
import type { CommentView, Quote } from "./comments"

const session = SessionId.make("s_7f3a")
const id = (name: string) => EventId.make(name)

const comment: CommentView = {
  id: CommentId.make("c-8f2"),
  chunk: ChunkId.make("commit-draft"),
  path: FilePath.make("src/frames/commit.ts"),
  range: { side: "new", start: 53, end: 55 },
  commit: CommitSha.make("a1c9e2f"),
  lines: ["a", "b", "c"],
  body: "VersionConflict should carry frameId",
  createdAt: 0,
  replies: [],
  state: {
    _tag: "Open",
    place: { chunk: ChunkId.make("commit-draft"), path: FilePath.make("src/frames/commit.ts"), range: { side: "new", start: 55, end: 57 } }
  },
  unsent: true,
  deletable: false,
  fixedIn: [],
  fixes: []
}

const sent = (name: string, comments = 2): SessionEvent => ({
  type: "review_comments",
  id: id(name),
  session,
  summary: null,
  comments: Array.from({ length: comments }, () => eventComment(comment, null))
})
const one = (name: string): SessionEvent => ({ type: "comment", id: id(name), session, comment: eventComment(comment, null) })
const chat = (name: string, chunk: ChunkId | null = ChunkId.make("commit-draft"), quote: Quote | null = null): SessionEvent => ({
  type: "chat",
  id: id(name),
  session,
  message: MessageId.make(name),
  chunk,
  quote: quote === null ? null : eventQuote(quote),
  body: "Why throw here?"
})
const approved = (name: string): SessionEvent => ({ type: "approved", id: id(name), session, head: CommitSha.make("c2e4f11") })
const closed = (name: string): SessionEvent => ({ type: "closed", id: id(name), session })

const facts = (...log: ReadonlyArray<readonly [SessionEvent, delivered: boolean]>): SessionFacts => ({
  id: session,
  agent: "Claude Code",
  log: log.map(([event, delivered]): LoggedEvent => ({ event, delivered }))
})

const nobody: Presence = { listening: false, returned: null }
const listening: Presence = { listening: true, returned: null }
const returned = (last: string, at = 1_000): Presence => ({ listening: false, returned: { last: id(last), at } })

describe("agentStatus (section 03, Agent session)", () => {
  const cases: ReadonlyArray<readonly [string, SessionFacts, Presence, AgentStatus]> = [
    ["opened, nobody listened yet", facts(), nobody, { _tag: "Offline", queued: 0 }],
    ["wait is running: waiting (S-36)", facts([sent("e1"), true]), listening, { _tag: "Waiting" }],
    ["wait returned your comments, no new wait yet: working (S-37)", facts([sent("e1", 3), false]), returned("e1"), { _tag: "Working", comments: 3, messages: 0, since: 1_000 }],
    ["working counts every comment that wait returned", facts([sent("e1", 2), false], [one("e2"), false]), returned("e2"), { _tag: "Working", comments: 3, messages: 0, since: 1_000 }],
    ["working ignores sends made after wait returned", facts([one("e1"), false], [sent("e2"), false]), returned("e1"), { _tag: "Working", comments: 1, messages: 0, since: 1_000 }],
    ["working says since when, so an agent that died while fixing shows its age", facts([sent("e1", 1), false]), returned("e1", 1_765_000_000_000), { _tag: "Working", comments: 1, messages: 0, since: 1_765_000_000_000 }],
    ["working counts chat messages apart from comments (S-10)", facts([one("e1"), false], [chat("e2"), false]), returned("e2"), { _tag: "Working", comments: 1, messages: 1, since: 1_000 }],
    ["what wait returned was acked already: offline, not working", facts([sent("e1"), true]), returned("e1"), { _tag: "Offline", queued: 0 }],
    ["wait runs again: waiting (S-39)", facts([sent("e1"), true]), listening, { _tag: "Waiting" }],
    ["no wait, nothing returned, two sends queued: offline (S-41)", facts([sent("e1"), true], [one("e2"), false], [sent("e3"), false]), nobody, { _tag: "Offline", queued: 2 }],
    ["approved: ended, even before the agent hears it (S-42)", facts([approved("e1"), false]), listening, { _tag: "Ended" }],
    ["closed: ended", facts([sent("e1"), true], [closed("e2"), false]), nobody, { _tag: "Ended" }]
  ]

  for (const [name, session, presence, expected] of cases) {
    it(name, () => {
      assert.deepStrictEqual(agentStatus(session, presence), expected)
    })
  }
})

describe("delivery (at least once, in order)", () => {
  const log = facts([sent("e1"), true], [one("e2"), false], [sent("e3"), false], [approved("e4"), false])

  it("pending is every event not yet delivered, in the order it was sent", () => {
    assert.deepStrictEqual(pending(log).map((event) => event.id), ["e2", "e3", "e4"])
  })

  it("acks what the last wait returned and nothing after it", () => {
    assert.deepStrictEqual(upTo(log, id("e3")).map((event) => event.id), ["e2", "e3"])
  })

  it("acks nothing for an event it doesn't know or already delivered", () => {
    assert.deepStrictEqual([upTo(log, id("e1")), upTo(log, id("zz"))], [[], []])
  })
})

describe("events on the wire", () => {
  it("prints a comment with its current place, its lines as \"53-55\" and the code there", () => {
    const event: SessionEvent = { ...sent("e1", 0), type: "review_comments", summary: null, comments: [eventComment(comment, ["x", "y", "z"])] }

    assert.deepStrictEqual(JSON.parse(Schema.encodeSync(SessionEventJson)(event)), {
      type: "review_comments",
      id: "e1",
      session: "s_7f3a",
      summary: null,
      comments: [{
        id: "c-8f2",
        chunk: "commit-draft",
        file: "src/frames/commit.ts",
        side: "new",
        lines: "55-57",
        body: "VersionConflict should carry frameId",
        code: ["x", "y", "z"],
        replies: []
      }]
    })
  })

  it("prints a chat message with its chunk, or null for the Overview, the lines it asks about, and its text", () => {
    const quote: Quote = {
      path: FilePath.make("src/frames/commit.ts"),
      range: { side: "new", start: 53, end: 55 },
      commit: CommitSha.make("a1c9e2f"),
      lines: ["x", "y", "z"]
    }
    const events = [chat("m1"), chat("m2", null), chat("m3", ChunkId.make("commit-draft"), quote)]
    assert.deepStrictEqual(events.map((event) => JSON.parse(Schema.encodeSync(SessionEventJson)(event))), [
      { type: "chat", id: "m1", session: "s_7f3a", message: "m1", chunk: "commit-draft", quote: null, body: "Why throw here?" },
      { type: "chat", id: "m2", session: "s_7f3a", message: "m2", chunk: null, quote: null, body: "Why throw here?" },
      {
        type: "chat",
        id: "m3",
        session: "s_7f3a",
        message: "m3",
        chunk: "commit-draft",
        quote: { file: "src/frames/commit.ts", side: "new", lines: "53-55", code: ["x", "y", "z"] },
        body: "Why throw here?"
      }
    ])
  })

  it("carries the thread's replies, so a reopened comment says what changed", () => {
    const replied = eventComment({
      ...comment,
      replies: [
        { id: ReplyId.make("r1"), comment: comment.id, author: { _tag: "Agent", name: "Claude Code", reply: { _tag: "Note" } }, body: "It can't throw", createdAt: 1 },
        { id: ReplyId.make("r2"), comment: comment.id, author: { _tag: "You" }, body: "It can, on an empty batch", createdAt: 2 }
      ]
    }, null)

    assert.deepStrictEqual(replied.replies, [{ from: "agent", body: "It can't throw" }, { from: "you", body: "It can, on an empty batch" }])
  })

  it("falls back to the written range and lines when the comment has no place now", () => {
    const gone = eventComment({ ...comment, state: { _tag: "Sent", place: null } }, null)

    assert.deepStrictEqual([gone.lines, gone.code], [{ start: 53, end: 55 }, ["a", "b", "c"]])
  })
})

it("counts open (with the agent's questions), sent and addressed comments for status", () => {
  const place = comment.state._tag === "Open" ? comment.state.place : null
  const states: ReadonlyArray<CommentView["state"]> = [
    { _tag: "Open", place },
    { _tag: "Asked", place },
    { _tag: "Sent", place },
    { _tag: "Addressed", place, commit: CommitSha.make("b7d1e00") },
    { _tag: "Resolved", place },
    { _tag: "Outdated" }
  ]

  assert.deepStrictEqual(commentCounts(states.map((state) => ({ ...comment, state }))), { open: 2, sent: 1, addressed: 1 })
})
