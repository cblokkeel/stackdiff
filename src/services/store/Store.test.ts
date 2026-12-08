import { assert, describe, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Comment } from "../../domain/comments"
import { ApprovalId, ChunkId, CommentId, CommitSha, ContentHash, FilePath, PlanId, ReplyId, SendId } from "../../domain/ids"
import type { PlanFact } from "../../domain/plan"
import { type Change, defaultDiffSettings, type Mark, type ReviewEvent } from "../../domain/review"
import { Store } from "./Store"

const marksOf = (store: Store["Service"], change: Change) =>
  store.facts(change).pipe(Effect.map((facts) => facts.marks))

const feature = { branch: "feature", base: "main" }
const other = { branch: "other", base: "main" }

const batch = ChunkId.make("file:src/batch.ts")
const commit = ChunkId.make("file:src/commit.ts")

const markAt = (chunk: ChunkId, hash: string, head = "3e1a9f0"): Mark => ({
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

const send: Extract<ReviewEvent, { _tag: "Send" }> = {
  _tag: "Send",
  id: SendId.make("s1"),
  head: CommitSha.make("a1c9e2f"),
  content: ContentHash.make("seen"),
  summary: "Two nits"
}

const approval: Extract<ReviewEvent, { _tag: "Approval" }> = {
  _tag: "Approval",
  id: ApprovalId.make("a1"),
  head: CommitSha.make("a1c9e2f"),
  content: ContentHash.make("seen"),
  summary: null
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

  it.effect("keeps one mark per chunk, so marking twice is harmless", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.mark(feature, markAt(batch, "a1c9"))
      yield* store.mark(feature, markAt(batch, "a1c9"))

      assert.deepStrictEqual(yield* marksOf(store, feature), [markAt(batch, "a1c9")])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("replaces a chunk's mark when you mark it at a new hash", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.mark(feature, markAt(batch, "a1c9", "3e1a9f0"))
      yield* store.mark(feature, markAt(batch, "d04f", "7b2e410"))

      assert.deepStrictEqual(yield* marksOf(store, feature), [markAt(batch, "d04f", "7b2e410")])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("unmarks one chunk, and unmarking twice is harmless", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.mark(feature, markAt(batch, "a1c9"))
      yield* store.mark(feature, markAt(commit, "77aa"))
      yield* store.unmark(feature, batch)
      yield* store.unmark(feature, batch)

      assert.deepStrictEqual(yield* marksOf(store, feature), [markAt(commit, "77aa")])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("keeps each change's marks apart, detached HEAD included", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const detached = { branch: null, base: "main" }
      yield* store.mark(feature, markAt(batch, "a1c9"))
      yield* store.mark(detached, markAt(batch, "ffff"))

      assert.deepStrictEqual(
        [yield* marksOf(store, feature), yield* marksOf(store, other), yield* marksOf(store, detached)],
        [[markAt(batch, "a1c9")], [], [markAt(batch, "ffff")]]
      )
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("starts with the default diff settings and replaces them whole", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const before = yield* store.diffSettings
      yield* store.setDiffSettings({ layout: "split", whitespace: "hide" })

      assert.deepStrictEqual([before, yield* store.diffSettings], [
        defaultDiffSettings,
        { layout: "split", whitespace: "hide" }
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
      const reply = { id: ReplyId.make("r1"), comment: nit.id, body: "Done in 04", createdAt: 2 }
      yield* store.comment(feature, nit)
      yield* store.reply(reply)
      yield* store.reply(reply)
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

  it.effect("records a send with its comments once, and keeps sends and approvals in order", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const later = { ...nit, id: CommentId.make("c2") }
      yield* store.comment(feature, nit)
      yield* store.comment(feature, later)
      yield* store.send(feature, send, [nit.id])
      yield* store.send(feature, send, [nit.id, later.id])
      yield* store.approve(feature, approval)
      yield* store.approve(feature, approval)
      const facts = yield* store.facts(feature)

      assert.deepStrictEqual([facts.sent, facts.events], [[nit.id], [send, approval]])
    }).pipe(Effect.provide(Store.layerMemory)))

  it.effect("keeps marks, comments and settings after the database is opened again", () =>
    Effect.gen(function*() {
      const directory = mkdtempSync(join(tmpdir(), "stackdiff-store-"))
      const layer = () => Store.layerAt(join(directory, "review.db"))
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(directory, { recursive: true, force: true })))

      yield* Effect.gen(function*() {
        const store = yield* Store
        yield* store.mark(feature, markAt(batch, "a1c9"))
        yield* store.setDiffSettings({ layout: "split", whitespace: "show" })
        yield* store.comment(feature, nit)
      }).pipe(Effect.provide(layer()))

      const reopened = yield* Effect.gen(function*() {
        const store = yield* Store
        const facts = yield* store.facts(feature)
        return [facts.marks, facts.comments, yield* store.diffSettings] as const
      }).pipe(Effect.provide(layer()))

      assert.deepStrictEqual(reopened, [[markAt(batch, "a1c9")], [nit], { layout: "split", whitespace: "show" }])
    }).pipe(Effect.scoped))
})
