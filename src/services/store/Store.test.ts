import { assert, describe, it } from "@effect/vitest"
import { Database } from "bun:sqlite"
import { Effect, Option, Schema } from "effect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ChatMessage } from "../../domain/chat"
import type { Comment, Quote, Reply } from "../../domain/comments"
import {
  ChunkId,
  CommentId,
  CommitSha,
  ContentHash,
  EventId,
  FilePath,
  MessageId,
  PlanId,
  PrNumber,
  PushId,
  ReplyId,
  SendId,
  SessionId,
  ShipId
} from "../../domain/ids"
import type { PlanFact } from "../../domain/plan"
import { type Approval, type Change, defaultDiffSettings, type Send } from "../../domain/review"
import { type SessionEvent, SessionEventJson } from "../../domain/session"
import { BranchTemplate, defaultShipSettings, type Pushed, type ShipSettings, type Shipped, TitleTemplate } from "../../domain/ship"
import { Store, type Telling } from "./Store"

const approvalsOf = (store: Store["Service"], change: Change) =>
  store.facts(change).pipe(Effect.map((facts) => facts.approvals))

const undoMigrationsFrom18 = (db: Database) => {
  db.run("ALTER TABLE ship_templates DROP COLUMN title_template")
  db.run("ALTER TABLE ship_templates DROP COLUMN instructions")
  db.run("DROP TABLE pr_descriptions")
}

const feature = { branch: "feature", base: "main" }
const other = { branch: "other", base: "main" }

const batch = ChunkId.make("file:src/batch.ts")
const commit = ChunkId.make("file:src/commit.ts")

const approvalAt = (chunk: ChunkId, hash: string, head = "3e1a9f0"): Approval => ({
  chunk,
  hash: ContentHash.make(hash),
  head: CommitSha.make(head)
})

const nit: Comment = {
  id: CommentId.make("c1"),
  chunk: commit,
  path: FilePath.make("src/commit.ts"),
  range: { side: "new", start: 53, end: 55 },
  commit: CommitSha.make("a1c9e2f"),
  lines: ["if (stale) {", "  throw new VersionConflict()", "}"],
  body: "VersionConflict should carry frameId",
  createdAt: 1
}

const send: Send = {
  id: SendId.make("s1"),
  head: CommitSha.make("a1c9e2f"),
  content: ContentHash.make("seen"),
  summary: "Two nits"
}

const planFact = (id: string, title: string): PlanFact => ({
  id: PlanId.make(id),
  head: CommitSha.make("3e1a9f0"),
  base: CommitSha.make("5b0d1aa"),
  plan: {
    agent: "Claude Code",
    chunks: [{ id: ChunkId.make("batch"), title, summary: "Adds it.", owns: [{ path: FilePath.make("src/batch.ts") }] }]
  }
})

describe("Store", () => {
  it.effect("keeps the latest plan per change as given, and storing one twice is harmless", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const first = planFact("p1", "Queue frames")
      const second = { ...planFact("p2", "Queue frames in a batch"), head: CommitSha.make("b7d1e00") }
      yield* store.savePlan(feature, first)
      yield* store.savePlan(feature, second)
      yield* store.savePlan(feature, second)

      assert.deepStrictEqual(
        [yield* store.plan(feature), yield* store.plan(other)],
        [Option.some(second), Option.none()]
      )
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("keeps one approval per chunk, so approving twice is harmless", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.approve(feature, approvalAt(batch, "a1c9"))
      yield* store.approve(feature, approvalAt(batch, "a1c9"))

      assert.deepStrictEqual(yield* approvalsOf(store, feature), [approvalAt(batch, "a1c9")])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("replaces a chunk's approval when you approve it at a new hash", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.approve(feature, approvalAt(batch, "a1c9", "3e1a9f0"))
      yield* store.approve(feature, approvalAt(batch, "d04f", "7b2e410"))

      assert.deepStrictEqual(yield* approvalsOf(store, feature), [approvalAt(batch, "d04f", "7b2e410")])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("unapproves one chunk, and unapproving twice is harmless", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.approve(feature, approvalAt(batch, "a1c9"))
      yield* store.approve(feature, approvalAt(commit, "77aa"))
      yield* store.unapprove(feature, batch)
      yield* store.unapprove(feature, batch)

      assert.deepStrictEqual(yield* approvalsOf(store, feature), [approvalAt(commit, "77aa")])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("keeps each change's approvals apart, detached HEAD included", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const detached = { branch: null, base: "main" }
      yield* store.approve(feature, approvalAt(batch, "a1c9"))
      yield* store.approve(detached, approvalAt(batch, "ffff"))

      assert.deepStrictEqual(
        [yield* approvalsOf(store, feature), yield* approvalsOf(store, other), yield* approvalsOf(store, detached)],
        [[approvalAt(batch, "a1c9")], [], [approvalAt(batch, "ffff")]]
      )
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("starts with the default diff settings and replaces them whole", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const before = yield* store.diffSettings
      yield* store.setDiffSettings({ layout: "split", whitespace: "show" })

      assert.deepStrictEqual([before, yield* store.diffSettings], [
        defaultDiffSettings,
        { layout: "split", whitespace: "show" }
      ])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("starts with Auto and {chunk}, keeps the templates per review and offers the last ones to a new review", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const before = yield* store.shipSettings(feature)
      const chosen: ShipSettings = {
        tool: "graphite",
        branchTemplate: BranchTemplate.make("LIN-482-{chunk}"),
        titleTemplate: TitleTemplate.make("LIN-482: {title}"),
        instructions: "Link LIN-482."
      }
      yield* store.setShipSettings(feature, chosen)
      const later: ShipSettings = {
        tool: "graphite",
        branchTemplate: BranchTemplate.make("LIN-9-{chunk}"),
        titleTemplate: TitleTemplate.make("LIN-9: {title}"),
        instructions: "Link LIN-9."
      }
      yield* store.setShipSettings(other, later)
      yield* store.setStackTool("git")

      assert.deepStrictEqual(
        [before, yield* store.shipSettings(feature), yield* store.shipSettings(other), yield* store.shipSettings({ branch: "new", base: "main" })],
        [defaultShipSettings, { ...chosen, tool: "git" }, { ...later, tool: "git" }, { ...later, tool: "git" }]
      )
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("reads ship settings saved before titles and instructions: the review's branch template, the repo's title", () =>
    Effect.gen(function*() {
      const directory = mkdtempSync(join(tmpdir(), "stackdiff-store-"))
      const filename = join(directory, "review.db")
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(directory, { recursive: true, force: true })))
      const withStore = <A>(use: (store: Store["Service"]) => Effect.Effect<A>) =>
        Effect.flatMap(Store, use).pipe(Effect.provide(Store.layerAt(filename)))
      yield* withStore((store) => store.shipSettings(feature))
      const db = new Database(filename)
      db.run("INSERT INTO settings (name, value) VALUES ('ship', ?)", [JSON.stringify({ tool: "git", branchTemplate: "LIN-1-{chunk}" })])
      db.run("INSERT INTO ship_templates (branch, base, template) VALUES ('feature', 'main', 'LIN-2-{chunk}')")
      db.close()

      const saved = yield* withStore((store) => store.shipSettings(feature))
      yield* withStore((store) =>
        store.setShipSettings(other, { ...saved, titleTemplate: TitleTemplate.make("LIN-3: {title}"), instructions: "Lead with why." }))
      const afterOther = yield* withStore((store) => store.shipSettings(feature))

      assert.deepStrictEqual([saved, afterOther], [
        { tool: "git", branchTemplate: BranchTemplate.make("LIN-2-{chunk}"), titleTemplate: TitleTemplate.make(""), instructions: "" },
        {
          tool: "git",
          branchTemplate: BranchTemplate.make("LIN-2-{chunk}"),
          titleTemplate: TitleTemplate.make("LIN-3: {title}"),
          instructions: "Lead with why."
        }
      ])
    }).pipe(Effect.scoped))

  it.effect("reads a stack tool saved before ship settings existed: detect becomes auto", () =>
    Effect.gen(function*() {
      const directory = mkdtempSync(join(tmpdir(), "stackdiff-store-"))
      const filename = join(directory, "review.db")
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(directory, { recursive: true, force: true })))
      const savedBefore = (value: string) => {
        const db = new Database(filename)
        db.run("DELETE FROM settings")
        db.run("INSERT INTO settings (name, value) VALUES ('stack-tool', ?)", [JSON.stringify(value)])
        db.run("DELETE FROM effect_sql_migrations WHERE migration_id >= 11")
        db.run("DROP TABLE deletions")
        db.run("ALTER TABLE handed DROP COLUMN head")
        db.run("DROP TABLE ship_templates")
        db.run("DROP TABLE review_moves")
        db.run("DROP TABLE pr_descriptions")
        db.close()
      }
      const shipSettings = Effect.flatMap(Store, (store) => store.shipSettings(feature)).pipe(
        Effect.provide(Store.layerAt(filename))
      )

      yield* shipSettings
      savedBefore("detect")
      const fromDetect = yield* shipSettings
      savedBefore("gh-stack")
      const fromGhStack = yield* shipSettings

      assert.deepStrictEqual([fromDetect, fromGhStack], [defaultShipSettings, { ...defaultShipSettings, tool: "gh-stack" }])
    }).pipe(Effect.scoped))

  it.effect("links PRs shipped before links followed the tool to Graphite when the repo ships with Graphite", () =>
    Effect.gen(function*() {
      const directory = mkdtempSync(join(tmpdir(), "stackdiff-store-"))
      const filename = join(directory, "review.db")
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(directory, { recursive: true, force: true })))
      const shipped: Shipped = {
        id: ShipId.make("ship-batch"),
        number: PrNumber.make(30218),
        url: "https://github.com/acme/frames/pull/30218",
        head: "feature-batch",
        chunk: batch
      }
      const pushed: Pushed = {
        id: PushId.make("push-batch"),
        pr: shipped.id,
        commit: CommitSha.make("a1c9e2f"),
        onto: "main",
        on: CommitSha.make("5b0d1aa"),
        hashes: []
      }
      const urlsAfterMigrating = (tool: ShipSettings["tool"]) =>
        Effect.gen(function*() {
          yield* Effect.flatMap(Store, (store) =>
            Effect.all([
              store.ship(feature, shipped, pushed, 1),
              store.setShipSettings(feature, { ...defaultShipSettings, tool })
            ])).pipe(Effect.provide(Store.layerAt(filename)))
          const db = new Database(filename)
          db.run("UPDATE prs SET url = ?", [shipped.url])
          db.run("DELETE FROM effect_sql_migrations WHERE migration_id >= 16")
          db.run("DROP TABLE deletions")
          undoMigrationsFrom18(db)
          db.close()
          const facts = yield* Effect.flatMap(Store, (store) => store.facts(feature)).pipe(Effect.provide(Store.layerAt(filename)))
          return facts.shipped.map((pr) => pr.url)
        })

      assert.deepStrictEqual(
        [yield* urlsAfterMigrating("git"), yield* urlsAfterMigrating("auto"), yield* urlsAfterMigrating("graphite")],
        [
          ["https://github.com/acme/frames/pull/30218"],
          ["https://github.com/acme/frames/pull/30218"],
          ["https://app.graphite.com/github/pr/acme/frames/30218"]
        ]
      )
    }).pipe(Effect.scoped))

  it.effect("follows a review to the branch HEAD moved to: reads and writes land on the first change", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const top = { branch: "LIN-482-commit-draft", base: "main" }
      const higher = { branch: "LIN-482-retry", base: "main" }
      const mark = approvalAt(batch, "a1")
      yield* store.approve(feature, mark)
      yield* store.follow(feature, top)
      yield* store.comment(top, nit)
      yield* store.follow(top, higher)
      const [onFeature, onTop, onHigher] = [yield* store.facts(feature), yield* store.facts(top), yield* store.facts(higher)]

      assert.deepStrictEqual([onTop, onHigher], [onFeature, onFeature])
      assert.deepStrictEqual([onFeature.approvals, onFeature.comments.map((comment) => comment.id)], [[mark], [nit.id]])
      assert.deepStrictEqual((yield* store.facts(other)).approvals, [])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("keeps the last page visited per change, replaced whole", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const before = (yield* store.facts(feature)).lastVisit
      yield* store.visit(feature, { _tag: "Overview" })
      yield* store.visit(feature, { _tag: "Chunk", id: commit })
      yield* store.visit(other, { _tag: "Chunk", id: batch })

      assert.deepStrictEqual([before, (yield* store.facts(feature)).lastVisit, (yield* store.facts(other)).lastVisit], [
        null,
        { _tag: "Chunk", id: commit },
        { _tag: "Chunk", id: batch }
      ])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("stores a comment once, whatever the retries, and keeps it to its change", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.comment(feature, nit)
      yield* store.comment(feature, { ...nit, body: "a retry never rewrites it" })

      assert.deepStrictEqual(
        [(yield* store.facts(feature)).comments, (yield* store.facts(other)).comments],
        [[nit], []]
      )
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("keeps replies, resolutions and outdated marks idempotent", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const reply: Reply = { id: ReplyId.make("r1"), comment: nit.id, author: { _tag: "You" }, body: "Done in 04", createdAt: 2 }
      yield* store.comment(feature, nit)
      yield* store.reply(reply, null)
      yield* store.reply(reply, null)
      yield* store.resolve(nit.id)
      yield* store.resolve(nit.id)
      yield* store.outdate([nit.id], CommitSha.make("c2e4f11"))
      yield* store.outdate([nit.id], CommitSha.make("d000000"))
      const resolved = yield* store.facts(feature)
      yield* store.unresolve(nit.id)
      yield* store.unresolve(nit.id)
      const unresolved = yield* store.facts(feature)

      assert.deepStrictEqual(
        [resolved.replies, resolved.resolved, resolved.outdated, unresolved.resolved],
        [[reply], [nit.id], [nit.id], []]
      )
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("records a send with its comments once", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const later = { ...nit, id: CommentId.make("c2") }
      yield* store.comment(feature, nit)
      yield* store.comment(feature, later)
      yield* store.send(feature, send, [{ comment: nit.id, after: 0, head: send.head }], null)
      yield* store.send(feature, send, [{ comment: nit.id, after: 0, head: send.head }, { comment: later.id, after: 0, head: send.head }], null)
      const facts = yield* store.facts(feature)

      assert.deepStrictEqual([facts.handed, facts.session], [
        [{ comment: nit.id, after: 0, head: send.head, toAgentAt: null }],
        null
      ])
    }).pipe(Effect.provide(Store.layerMemory)))

  describe("chat", () => {
    const session = SessionId.make("s_7f3a")
    const asked = (quote: Quote | null): ChatMessage => ({
      _tag: "Asked",
      id: MessageId.make("m1"),
      on: { _tag: "Chunk", id: commit },
      quote,
      body: "Why throw here?",
      createdAt: 1
    })
    const chatEvent: SessionEvent = {
      type: "chat",
      id: EventId.make("m1"),
      session,
      message: MessageId.make("m1"),
      chunk: commit,
      quote: null,
      body: "Why throw here?"
    }
    const quoted: Quote = { path: nit.path, range: nit.range, commit: nit.commit, lines: nit.lines }

    it.effect("keeps a question with the lines it quotes once, whatever the retries, and tells the agent with it", () =>
      Effect.gen(function*() {
        const store = yield* Store
        yield* store.openSession(feature, { id: session, agent: "Claude Code", createdAt: 1 })
        const telling: Telling = { event: chatEvent, handed: [], createdAt: 2 }
        yield* store.chat(feature, asked(quoted), telling)
        yield* store.chat(feature, asked(quoted), telling)

        assert.deepStrictEqual(
          [yield* store.chatMessages(feature), yield* store.chatMessages(other), (yield* store.facts(feature)).session?.log],
          [[asked(quoted)], [], [{ event: chatEvent, delivered: false }]]
        )
      }).pipe(Effect.provide(Store.layerMemory)))

    it.effect("reads chat written before quotes existed as quoting no lines", () =>
      Effect.gen(function*() {
        const directory = mkdtempSync(join(tmpdir(), "stackdiff-store-"))
        const filename = join(directory, "review.db")
        yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(directory, { recursive: true, force: true })))
        const read = Effect.flatMap(Store, (store) =>
          Effect.all([store.chatMessages(feature), Effect.map(store.facts(feature), (facts) => facts.session?.log)])).pipe(
            Effect.provide(Store.layerAt(filename))
          )
        yield* Effect.flatMap(Store, (store) => store.openSession(feature, { id: session, agent: "Claude Code", createdAt: 1 })).pipe(
          Effect.provide(Store.layerAt(filename))
        )
        const db = new Database(filename)
        const withoutQuote = (json: string) => JSON.stringify({ ...JSON.parse(json), quote: undefined })
        const before = withoutQuote(Schema.encodeSync(Schema.fromJsonString(ChatMessage))(asked(null)))
        const eventBefore = withoutQuote(Schema.encodeSync(SessionEventJson)(chatEvent))
        db.run("INSERT INTO chat_messages (id, branch, base, message) VALUES ('m1', 'feature', 'main', ?)", [before])
        db.run("INSERT INTO session_events (id, session, event, created_at) VALUES ('m1', ?, ?, 2)", [session, eventBefore])
        db.run("DELETE FROM effect_sql_migrations WHERE migration_id >= 15")
        db.run("DROP TABLE deletions")
        undoMigrationsFrom18(db)
        db.close()

        assert.deepStrictEqual(yield* read, [[asked(null)], [{ event: chatEvent, delivered: false }]])
      }).pipe(Effect.scoped))
  })

  describe("agent sessions", () => {
    const session = SessionId.make("s_7f3a")
    const told = (event: SessionEvent, handed: Telling["handed"] = []): Telling => ({ event, handed, createdAt: 3 })
    const question: Reply = {
      id: ReplyId.make("r1"),
      comment: nit.id,
      author: { _tag: "Agent", name: "Claude Code", reply: { _tag: "Question" } },
      body: "Which retry count?",
      createdAt: 4
    }
    const answer: SessionEvent = { type: "answer", id: EventId.make("r2"), session, comment: nit.id, body: "3" }
    const closed: SessionEvent = { type: "closed", id: EventId.make("e9"), session }
    const sentEvent: SessionEvent = {
      type: "review_comments",
      id: EventId.make(send.id),
      session,
      summary: null,
      comments: []
    }

    it.effect("logs what went to the agent in order, once per id, with the comments it handed", () =>
      Effect.gen(function*() {
        const store = yield* Store
        yield* store.comment(feature, nit)
        yield* store.openSession(feature, { id: session, agent: "Claude Code", createdAt: 1 })
        yield* store.openSession(feature, { id: session, agent: "Claude Code", createdAt: 1 })
        yield* store.send(feature, send, [{ comment: nit.id, after: 0, head: send.head }], told(sentEvent, [{ comment: nit.id, after: 0, head: send.head }]))
        yield* store.reply(question, null)
        yield* store.reply({ ...question, id: ReplyId.make("r2"), author: { _tag: "You" }, body: "3" }, told(answer, [{ comment: nit.id, after: 2, head: send.head }]))
        yield* store.tell(told(closed))
        yield* store.tell(told(closed))
        yield* store.deliver([sentEvent.id])
        yield* store.deliver([sentEvent.id])
        const facts = yield* store.facts(feature)

        assert.deepStrictEqual([facts.session, facts.handed, facts.replies[0]], [
          {
            id: session,
            agent: "Claude Code",
            log: [
              { event: sentEvent, delivered: true },
              { event: answer, delivered: false },
              { event: closed, delivered: false }
            ]
          },
          [{ comment: nit.id, after: 0, head: send.head, toAgentAt: 3 }, { comment: nit.id, after: 2, head: send.head, toAgentAt: 3 }],
          question
        ])
      }).pipe(Effect.provide(Store.layerMemory)))

    it.effect("reads a session that approving every chunk ended, from before approval kept sessions open, as closed", () =>
      Effect.gen(function*() {
        const directory = mkdtempSync(join(tmpdir(), "stackdiff-store-"))
        const filename = join(directory, "review.db")
        yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(directory, { recursive: true, force: true })))
        const facts = Effect.flatMap(Store, (store) => store.facts(feature)).pipe(Effect.provide(Store.layerAt(filename)))
        yield* Effect.flatMap(Store, (store) => store.openSession(feature, { id: session, agent: "Claude Code", createdAt: 1 })).pipe(
          Effect.provide(Store.layerAt(filename))
        )
        const db = new Database(filename)
        const approved = { type: "approved", id: "s_7f3a-approved", session, head: "3e1a9f0" }
        db.run("INSERT INTO session_events (id, session, event, created_at) VALUES (?, ?, ?, 2)", [approved.id, session, JSON.stringify(approved)])
        db.run("DELETE FROM effect_sql_migrations WHERE migration_id >= 20")
        db.close()

        assert.deepStrictEqual((yield* facts).session?.log, [
          { event: { type: "closed", id: EventId.make("s_7f3a-approved"), session }, delivered: false }
        ])
      }).pipe(Effect.scoped))

    it.effect("reads the latest session of the change only", () =>
      Effect.gen(function*() {
        const store = yield* Store
        yield* store.openSession(feature, { id: session, agent: "Claude Code", createdAt: 1 })
        yield* store.openSession(feature, { id: SessionId.make("s_later"), agent: "Codex", createdAt: 2 })
        const [mine, theirs] = [yield* store.facts(feature), yield* store.facts(other)]

        assert.deepStrictEqual([mine.session?.id, theirs.session], ["s_later", null])
      }).pipe(Effect.provide(Store.layerMemory)))
  })

  it.effect("keeps approvals, comments and settings after the database is opened again", () =>
    Effect.gen(function*() {
      const directory = mkdtempSync(join(tmpdir(), "stackdiff-store-"))
      const layer = () => Store.layerAt(join(directory, "review.db"))
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(directory, { recursive: true, force: true })))

      yield* Effect.gen(function*() {
        const store = yield* Store
        yield* store.approve(feature, approvalAt(batch, "a1c9"))
        yield* store.setDiffSettings({ layout: "split", whitespace: "show" })
        yield* store.comment(feature, nit)
      }).pipe(Effect.provide(layer()))

      const reopened = yield* Effect.gen(function*() {
        const store = yield* Store
        const facts = yield* store.facts(feature)
        return [facts.approvals, facts.comments, yield* store.diffSettings] as const
      }).pipe(Effect.provide(layer()))

      assert.deepStrictEqual(reopened, [[approvalAt(batch, "a1c9")], [nit], { layout: "split", whitespace: "show" }])
    }).pipe(Effect.scoped))
})
