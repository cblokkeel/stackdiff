import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Ref, Schema, Stream } from "effect"
import { HttpServer } from "effect/http"
import { HttpApiTest } from "effect/http-api"
import { TestClock } from "effect/testing"
import packageJson from "../../package.json" with { type: "json" }
import { Api, PlanRefused, type WriteAgentReply, WriteChat } from "../api/Api"
import type { Anchor } from "../domain/comments"
import { Added, Deleted, type FileDiff, Modified } from "../domain/diff"
import { Plan } from "../domain/plan"
import { ChunkId, CommentId, CommitSha, EventId, FilePath, MessageId, PlanId, ReplyId, SendId } from "../domain/ids"
import type { Page } from "../domain/review"
import type { AgentStatus } from "../domain/session"
import type { ChangeView, ChunkSummary } from "../domain/view"
import { Git, type TestRepo } from "../services/git/Git"
import { StackTool } from "../services/stack-tool/StackTool"
import { Store } from "../services/store/Store"
import { thisBuild } from "./build"
import { Handlers } from "./handlers"
import { ChangeState } from "./ChangeState"

const addedFile = (path: string, text = path): FileDiff =>
  Added.make({
    path: FilePath.make(path),
    hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, section: "", lines: [{ kind: "add", text }] }]
  })

const untexted = (file: FileDiff) => ({ file, oldText: "", newText: "" })

const edit = Modified.make({
  path: FilePath.make("a.ts"),
  hunks: [{
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
    section: "",
    lines: [{ kind: "del", text: "a.ts" }, { kind: "add", text: "a.ts!" }]
  }]
})

const first: TestRepo = {
  head: CommitSha.make("one"),
  mergeBase: CommitSha.make("base"),
  branch: "feature",
  diff: { files: [addedFile("a.ts"), addedFile("b.ts")] }
}
const second: TestRepo = {
  ...first,
  head: CommitSha.make("two"),
  diff: { files: [addedFile("a.ts", "a.ts!"), addedFile("b.ts")] },
  diffsSince: new Map([[first.head, { files: [edit] }]])
}
const third: TestRepo = { ...second, head: CommitSha.make("three"), diff: { files: [addedFile("c.ts")] } }

const client = HttpApiTest.groups(Api, ["change", "session", "system"])

const testLayer = (repo: Ref.Ref<TestRepo>) =>
  Layer.mergeAll(
    Handlers.pipe(
      Layer.provide(ChangeState.layer({ baseRef: "main" })),
      Layer.provide([Git.layerTest(repo), Store.layerMemory, StackTool.layerTest({})])
    ),
    HttpServer.layerServices
  )

const withRepo = <A, E, R>(effect: (repo: Ref.Ref<TestRepo>) => Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    const repo = yield* Ref.make(first)
    return yield* effect(repo).pipe(Effect.provide(testLayer(repo)))
  })

const commit = (repo: Ref.Ref<TestRepo>, next: TestRepo) =>
  Ref.set(repo, next).pipe(Effect.andThen(TestClock.adjust("1 second")))

const latestView = Effect.gen(function*() {
  const api = yield* client
  const views = yield* api.change.view()
  return yield* views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
})

const approvalOf = (chunk: ChunkSummary, head: CommitSha) => ({ change: changeAt(head), chunk: chunk.id, hash: chunk.hash })

describe("Api handlers", () => {
  it.effect("reports the package version and the build of the running code on health", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client

        const { version } = yield* api.system.health()

        assert.strictEqual(version, thisBuild.version)
        assert.match(version, new RegExp(`^${packageJson.version}\\+[0-9a-f]{12}$`))
      })
    ))

  it.effect("streams the current view, then each new one", () =>
    withRepo((repo) =>
      Effect.gen(function*() {
        const api = yield* client
        const views = yield* api.change.view()
        const received = yield* views.pipe(
          Stream.tap((view) => view.head === first.head ? commit(repo, second) : Effect.void),
          Stream.take(2),
          Stream.runCollect
        )

        assert.deepStrictEqual(received.map((view) => view.head), [first.head, second.head])
      })
    ))

  it.effect("approves and unapproves a chunk, and retrying either is harmless", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const [a] = (yield* latestView).chunks
        const states = []

        yield* api.change.approve({ payload: approvalOf(a!, first.head) })
        yield* api.change.approve({ payload: approvalOf(a!, first.head) })
        states.push((yield* latestView).progress)
        yield* api.change.unapprove({ payload: { change: changeAt(first.head), chunk: a!.id } })
        yield* api.change.unapprove({ payload: { change: changeAt(first.head), chunk: a!.id } })
        states.push((yield* latestView).progress)

        assert.deepStrictEqual(states, [{ approved: 1, total: 2 }, { approved: 0, total: 2 }])
      })
    ))

  it.effect("pushes the new view to every open stream when a chunk is approved", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const [a] = (yield* latestView).chunks
        const views = yield* api.change.view()
        const received = yield* views.pipe(
          Stream.tap((view) =>
            view.progress.approved === 0 ? api.change.approve({ payload: approvalOf(a!, first.head) }) : Effect.void
          ),
          Stream.take(2),
          Stream.runCollect
        )

        assert.deepStrictEqual(received.map((view) => view.chunks[0]?.review._tag), ["Unreviewed", "Approved"])
      })
    ))

  it.effect("replaces the diff settings whole", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const before = (yield* latestView).settings
        yield* api.change.setDiffSettings({ payload: { layout: "split", whitespace: "show" } })

        assert.deepStrictEqual([before, (yield* latestView).settings], [
          { layout: "unified", whitespace: "hide" },
          { layout: "split", whitespace: "show" }
        ])
      })
    ))

  it.effect("keeps the page you last opened in the view, and refuses one made against another branch (S-07)", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const { head, chunks: [a] } = yield* latestView
        const at = { branch: "feature", base: "main", head }
        yield* api.change.visit({ payload: { change: at, page: { _tag: "Chunk", id: a!.id } } })
        const error = yield* Effect.flip(
          api.change.visit({ payload: { change: { ...at, branch: "other" }, page: { _tag: "Overview" } } })
        )

        assert.deepStrictEqual([error._tag, (yield* latestView).lastVisit], ["ChangeMoved", { _tag: "Chunk", id: a!.id }])
      })
    ))

  it.effect("serves a chunk's files by content hash, for this view and the one before", () =>
    withRepo((repo) =>
      Effect.gen(function*() {
        const api = yield* client
        const old = (yield* latestView).chunks[0]!
        yield* commit(repo, second)
        const current = (yield* latestView).chunks[0]!

        assert.deepStrictEqual(
          [
            yield* api.change.chunk({ params: { hash: current.hash }, query: { head: second.head, whitespace: "show" } }),
            yield* api.change.chunk({ params: { hash: old.hash }, query: { head: first.head, whitespace: "show" } })
          ],
          [[untexted(addedFile("a.ts", "a.ts!"))], [untexted(addedFile("a.ts"))]]
        )
      })
    ))

  it.effect("reads a chunk's files once per head and whitespace setting, and never serves one head's files for another", () =>
    withRepo((repo) =>
      Effect.gen(function*() {
        const api = yield* client
        const withText = (text: string) => new Map([[FilePath.make("a.ts"), text]])
        yield* Ref.set(repo, { ...first, files: withText("read at one") })
        const { hash } = (yield* latestView).chunks[0]!
        const newText = (head: CommitSha, whitespace: "show" | "hide") =>
          api.change.chunk({ params: { hash }, query: { head, whitespace } }).pipe(Effect.map((files) => files[0]?.newText))

        const firstRead = yield* newText(first.head, "show")
        yield* Ref.update(repo, (current) => ({ ...current, files: withText("read later") }))
        const sameHead = yield* newText(first.head, "show")
        const otherWhitespace = yield* newText(first.head, "hide")
        yield* commit(repo, { ...first, head: CommitSha.make("one-again"), files: withText("read at one-again") })
        const sameHashNewHead = yield* newText(CommitSha.make("one-again"), "show")
        const oldHead = yield* newText(first.head, "show")

        assert.deepStrictEqual(
          [firstRead, sameHead, otherWhitespace, sameHashNewHead, oldHead],
          ["read at one", "read at one", "read later", "read at one-again", "read at one"]
        )
      })
    ))

  it.effect("serves what changed in a chunk since the head it was approved at", () =>
    withRepo((repo) =>
      Effect.gen(function*() {
        const api = yield* client
        yield* commit(repo, second)
        const current = (yield* latestView).chunks[0]!

        const interdiff = yield* api.change.chunk({
          params: { hash: current.hash },
          query: { head: second.head, whitespace: "show", since: first.head }
        })

        assert.deepStrictEqual(interdiff, [untexted(edit)])
      })
    ))

  it.effect("fails with ChunkNotFound for a hash older than one push", () =>
    withRepo((repo) =>
      Effect.gen(function*() {
        const api = yield* client
        const old = (yield* latestView).chunks[0]!
        yield* commit(repo, second)
        yield* commit(repo, third)

        const error = yield* Effect.flip(
          api.change.chunk({ params: { hash: old.hash }, query: { head: first.head, whitespace: "show" } })
        )
        assert.strictEqual(error._tag, "ChunkNotFound")
      })
    ))

  it.effect("serves a chunk's lines as numbered at the head asked for, when a shift kept its hash", () =>
    withRepo((repo) =>
      Effect.gen(function*() {
        const api = yield* client
        const at = (line: number): FileDiff =>
          Modified.make({
            path: FilePath.make("a.ts"),
            hunks: [{
              oldStart: line,
              oldLines: 1,
              newStart: line,
              newLines: 1,
              section: "",
              lines: [{ kind: "del", text: "old" }, { kind: "add", text: "new" }]
            }]
          })
        const before = { ...first, head: CommitSha.make("before-shift"), diff: { files: [at(10)] } }
        const after = { ...first, head: CommitSha.make("after-shift"), diff: { files: [at(12)] } }
        yield* commit(repo, before)
        const { hash } = (yield* latestView).chunks[0]!
        yield* commit(repo, after)
        const startsAt = (head: CommitSha) =>
          api.change.chunk({ params: { hash }, query: { head, whitespace: "show" } }).pipe(
            Effect.map((files) => files[0]?.file.hunks[0]?.newStart)
          )

        assert.deepStrictEqual([(yield* latestView).chunks[0]!.hash, yield* startsAt(before.head), yield* startsAt(after.head)], [
          hash,
          10,
          12
        ])
      })
    ))
})

const lines = (path: string, texts: ReadonlyArray<string>): FileDiff =>
  Added.make({
    path: FilePath.make(path),
    hunks: [{
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: texts.length,
      section: "",
      lines: texts.map((text) => ({ kind: "add", text }))
    }]
  })

const hunkOf = (oldStart: number, oldLines: number, newStart: number, rows: ReadonlyArray<readonly ["add" | "del", string]>) => ({
  oldStart,
  oldLines,
  newStart,
  newLines: rows.filter(([kind]) => kind === "add").length,
  section: "",
  lines: rows.map(([kind, text]) => ({ kind, text }))
})

const written: TestRepo = {
  head: CommitSha.make("a1c9e2f"),
  mergeBase: CommitSha.make("base"),
  branch: "feature",
  diff: { files: [lines("commit.ts", ["const draft", "if (stale) {", "  throw new VersionConflict()"])] }
}
const lineAddedAbove = Modified.make({ path: FilePath.make("commit.ts"), hunks: [hunkOf(0, 0, 1, [["add", "// atomic"]])] })
const shifted: TestRepo = {
  ...written,
  head: CommitSha.make("b7d1e00"),
  diff: { files: [lines("commit.ts", ["// atomic", "const draft", "if (stale) {", "  throw new VersionConflict()"])] },
  diffsSince: new Map([[written.head, { files: [lineAddedAbove] }]])
}
const edited: TestRepo = {
  ...written,
  head: CommitSha.make("c2e4f11"),
  diff: { files: [lines("commit.ts", ["// atomic", "const draft", "if (stale) {", "  throw new VersionConflict(id)"])] },
  diffsSince: new Map([[written.head, {
    files: [Modified.make({
      path: FilePath.make("commit.ts"),
      hunks: [
        hunkOf(0, 0, 1, [["add", "// atomic"]]),
        hunkOf(3, 1, 4, [["del", "  throw new VersionConflict()"], ["add", "  throw new VersionConflict(id)"]])
      ]
    })]
  }]])
}
const reverted: TestRepo = { ...shifted, head: CommitSha.make("d0d0d0d") }

const withCommentRepo = <A, E, R>(effect: (repo: Ref.Ref<TestRepo>) => Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    const repo = yield* Ref.make(written)
    return yield* effect(repo).pipe(Effect.provide(testLayer(repo)))
  })

const changeAt = (head: CommitSha, branch = "feature") => ({ branch, base: "main", head })
const commentId = CommentId.make("c-7f3")

const writeNit = (head = written.head) =>
  Effect.gen(function*() {
    const api = yield* client
    const [chunk] = (yield* latestView).chunks
    yield* api.change.comment({
      payload: {
        change: changeAt(head),
        id: commentId,
        chunk: chunk!.id,
        path: FilePath.make("commit.ts"),
        range: { side: "new", start: 2, end: 3 },
        body: "VersionConflict should carry frameId"
      }
    })
  })

const stateOf = Effect.map(latestView, (view) => view.comments.map((comment) => comment.state))

describe("Comments over the api", () => {
  it.effect("stores a comment at once with its lines, and a retry with the same id is harmless (S-11)", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        yield* writeNit()
        yield* writeNit()
        const view = yield* latestView

        assert.deepStrictEqual(view.comments.map((comment) => [comment.lines, comment.commit, comment.state._tag]), [
          [["if (stale) {", "  throw new VersionConflict()"], written.head, "Open"]
        ])
        assert.strictEqual(view.unsent, 1)
      })
    ))

  it.effect("follows its lines through a commit, then goes Outdated when they change, for good (R05)", () =>
    withCommentRepo((repo) =>
      Effect.gen(function*() {
        yield* writeNit()
        yield* commit(repo, shifted)
        const afterShift = yield* stateOf
        yield* commit(repo, edited)
        const afterEdit = yield* stateOf
        yield* commit(repo, reverted)
        const afterRevert = yield* stateOf

        const chunk = (yield* latestView).chunks[0]!.id
        assert.deepStrictEqual(afterShift, [{
          _tag: "Open",
          place: { chunk, path: FilePath.make("commit.ts"), range: { side: "new", start: 3, end: 4 } }
        }])
        assert.deepStrictEqual([afterEdit, afterRevert], [[{ _tag: "Outdated" }], [{ _tag: "Outdated" }]])
      })
    ))

  it.effect("replies, resolves and unresolves, each harmless to retry (S-25)", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const change = changeAt(written.head)
        const params = { comment: commentId }
        yield* writeNit()
        const reply = { change, id: ReplyId.make("r1"), body: "Or rebase instead?" }
        yield* api.change.reply({ params, payload: reply })
        yield* api.change.reply({ params, payload: reply })
        yield* api.change.resolve({ params, payload: { change } })
        yield* api.change.resolve({ params, payload: { change } })
        const resolved = (yield* latestView).comments[0]!
        yield* api.change.unresolve({ params, payload: { change } })

        assert.deepStrictEqual(
          [resolved.replies.map((r) => r.body), resolved.state._tag, (yield* stateOf)[0]?._tag],
          [["Or rebase instead?"], "Resolved", "Open"]
        )
      })
    ))

  it.effect("deletes an unsent comment, so it leaves the view and the unsent count", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        yield* writeNit()
        const before = (yield* latestView).unsent
        yield* api.change.deleteComment({ params: { comment: commentId }, payload: { change: changeAt(written.head) } })
        const view = yield* latestView

        assert.deepStrictEqual([before, view.unsent, view.comments], [1, 0, []])
      })
    ))

  it.effect("refuses a range outside the chunk, and an unknown comment", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const [chunk] = (yield* latestView).chunks
        const outside = yield* Effect.flip(api.change.comment({
          payload: {
            change: changeAt(written.head),
            id: commentId,
            chunk: chunk!.id,
            path: FilePath.make("commit.ts"),
            range: { side: "new", start: 3, end: 9 },
            body: "Too far"
          }
        }))
        const unknown = yield* Effect.flip(
          api.change.resolve({ params: { comment: CommentId.make("nope") }, payload: { change: changeAt(written.head) } })
        )

        assert.deepStrictEqual([outside._tag, unknown._tag], ["RangeNotInChunk", "CommentNotFound"])
      })
    ))

  it.effect("answers 409 ChangeMoved to a write made against another branch, and saves nothing", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const error = yield* Effect.flip(
          api.change.send({ payload: { change: changeAt(written.head, "other"), id: SendId.make("s1"), summary: null, chunk: null } })
        )

        assert.deepStrictEqual([error._tag, (yield* latestView).unsent], ["ChangeMoved", 0])
      })
    ))

  it.effect("answers 409 to a comment written against a head two pushes old", () =>
    withCommentRepo((repo) =>
      Effect.gen(function*() {
        yield* commit(repo, shifted)
        yield* commit(repo, edited)
        const error = yield* Effect.flip(writeNit(written.head))

        assert.strictEqual(error._tag, "ChangeMoved")
      })
    ))

  it.effect("sends the open comments once, and a retried send is harmless (S-16)", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        yield* writeNit()
        const before = (yield* latestView).unsent
        const send = { change: changeAt(written.head), id: SendId.make("s1"), summary: "One nit", chunk: null }
        yield* api.change.send({ payload: send })
        yield* api.change.send({ payload: send })

        assert.deepStrictEqual([before, (yield* latestView).unsent], [1, 0])
      })
    ))

  it.effect("sends only one chunk's open comments when the send names it, and the agent gets only those", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        yield* api.session.open({ payload: { change: changeAt(first.head), agent: "Claude Code" } })
        const [a, b] = (yield* latestView).chunks
        const commentOn = (id: string, chunk: ChunkSummary, path: string) =>
          api.change.comment({
            payload: {
              change: changeAt(first.head),
              id: CommentId.make(id),
              chunk: chunk.id,
              path: FilePath.make(path),
              range: { side: "new", start: 1, end: 1 },
              body: `nit on ${path}`
            }
          })
        yield* commentOn("on-a", a!, "a.ts")
        yield* commentOn("on-b", b!, "b.ts")
        yield* api.change.send({ payload: { change: changeAt(first.head), id: SendId.make("s1"), summary: null, chunk: a!.id } })
        const view = yield* latestView
        const { events } = yield* waitFor()

        assert.deepStrictEqual(view.comments.map((comment) => [comment.id, comment.unsent]), [["on-a", false], ["on-b", true]])
        assert.deepStrictEqual(
          events.map((event) => event.type === "review_comments" ? event.comments.map((comment) => comment.id) : []),
          [["on-a"]]
        )
      })
    ))

  it.effect("approves a chunk with open comments and keeps them open (S-14)", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        yield* writeNit()
        yield* api.change.send({ payload: { change: changeAt(written.head), id: SendId.make("s1"), summary: null, chunk: null } })
        const [chunk] = (yield* latestView).chunks
        yield* api.change.approve({ payload: approvalOf(chunk!, written.head) })
        const view = yield* latestView

        assert.deepStrictEqual([view.progress, view.comments.map((comment) => comment.state._tag)], [
          { approved: 1, total: 1 },
          ["Open"]
        ])
      })
    ))
})

it.effect("answers 409 to an approval made against another branch", () =>
  withRepo(() =>
    Effect.gen(function*() {
      const api = yield* client
      const [a] = (yield* latestView).chunks
      const error = yield* Effect.flip(
        api.change.approve({ payload: { ...approvalOf(a!, first.head), change: changeAt(first.head, "other") } })
      )

      assert.deepStrictEqual([error._tag, (yield* latestView).progress.approved], ["ChangeMoved", 0])
    })
  ))

const planOf = (owners: { readonly a: string; readonly b: string }) =>
  Schema.decodeUnknownSync(Plan)({
    agent: "Claude Code",
    chunks: [
      { id: "first", title: "First", summary: "Adds a.\nStands alone.", owns: [{ path: owners.a }] },
      { id: "second", title: "Second", summary: "Adds b.\nRelies on first.", dependsOn: ["first"], owns: [{ path: owners.b }] }
    ],
    overview: { headline: "How it fits", paragraph: "a then b.", wiring: { nodes: [], edges: [] }, handoffs: [] }
  })

const goodPlan = planOf({ a: "a.ts", b: "b.ts" })

describe("Chunk plans (S-34, S-35, R03)", () => {
  it.effect("chunks the change by an accepted plan, and sending it again is harmless", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const write = { change: changeAt(first.head), id: PlanId.make("p1"), plan: goodPlan }
        yield* api.change.plan({ payload: write })
        yield* api.change.plan({ payload: write })
        const view = yield* latestView

        assert.deepStrictEqual(
          [view.chunker, view.overview?.headline, view.chunks.map((chunk) => [chunk.id, chunk.summary, chunk.dependsOn])],
          [{ _tag: "Plan", agent: "Claude Code" }, "How it fits", [
            [ChunkId.make("first"), "Adds a.\nStands alone.", []],
            [ChunkId.make("second"), "Adds b.\nRelies on first.", [ChunkId.make("first")]]
          ]]
        )
      })
    ))

  it.effect("refuses a plan that leaves lines without a chunk, lists them, and changes nothing", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const error = yield* Effect.flip(api.change.plan({
          payload: { change: changeAt(first.head), id: PlanId.make("p1"), plan: planOf({ a: "a.ts", b: "a.ts" }) }
        }))

        assert.deepStrictEqual(error, new PlanRefused({
          problems: [
            { _tag: "Unowned", path: FilePath.make("b.ts"), hunk: "@@ -0,0 +1,1 @@", new: [{ start: 1, end: 1 }], old: [] },
            {
              _tag: "OwnedTwice",
              path: FilePath.make("a.ts"),
              hunk: "@@ -0,0 +1,1 @@",
              chunks: [ChunkId.make("first"), ChunkId.make("second")],
              new: [{ start: 1, end: 1 }],
              old: []
            }
          ]
        }))
        assert.deepStrictEqual((yield* latestView).chunker, { _tag: "PerFile" })
      })
    ))

  it.effect("says the change moved when the plan was written on another branch", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const error = yield* Effect.flip(api.change.plan({
          payload: { change: changeAt(first.head, "elsewhere"), id: PlanId.make("p1"), plan: goodPlan }
        }))

        assert.strictEqual(error._tag, "ChangeMoved")
      })
    ))

  it.effect("keeps planned chunks after a commit and puts unplanned lines in New changes (S-27)", () =>
    withRepo((repo) =>
      Effect.gen(function*() {
        const api = yield* client
        yield* api.change.plan({ payload: { change: changeAt(first.head), id: PlanId.make("p1"), plan: goodPlan } })
        const before = (yield* latestView).chunks
        const c = addedFile("c.ts")
        yield* commit(repo, {
          ...first,
          head: CommitSha.make("with-c"),
          diff: { files: [...first.diff.files, c] },
          diffsSince: new Map([[CommitSha.make("with-c"), { files: [Deleted.make({ path: c.path, hunks: c.hunks })] }]])
        })
        const after = (yield* latestView).chunks

        assert.deepStrictEqual(after.map((chunk) => [chunk.id, chunk.title]), [
          [ChunkId.make("first"), "First"],
          [ChunkId.make("second"), "Second"],
          [ChunkId.make("new-changes"), "New changes"]
        ])
        assert.deepStrictEqual(after.slice(0, 2).map((chunk) => chunk.hash), before.map((chunk) => chunk.hash))
      })
    ))
})


const opened = (head = written.head) =>
  Effect.flatMap(client, (api) => api.session.open({ payload: { change: changeAt(head), agent: "Claude Code" } }))

const waitFor = (timeout = 60_000) =>
  Effect.flatMap(client, (api) => api.session.wait({ payload: { change: { branch: "feature", base: "main" }, timeout } }))

const viewWhere = (found: (view: ChangeView) => boolean) =>
  Effect.gen(function*() {
    const api = yield* client
    const views = yield* api.change.view()
    return yield* views.pipe(Stream.filter(found), Stream.runHead, Effect.flatMap(Effect.fromOption))
  })

const statusIs = (tag: AgentStatus["_tag"]) => viewWhere((view) => view.session?.status._tag === tag)

const sendAll = (id: string, head = written.head) =>
  Effect.flatMap(client, (api) =>
    api.change.send({ payload: { change: changeAt(head), id: SendId.make(id), summary: "One nit", chunk: null } }))

const agentReply = (id: string, kind: WriteAgentReply["kind"], comment = commentId) =>
  Effect.flatMap(client, (api) =>
    api.session.reply({
      params: { comment },
      payload: { change: { branch: "feature", base: "main" }, id: ReplyId.make(id), body: "Added frameId", kind }
    }))

const yourReply = (id: string, body: string) =>
  Effect.flatMap(client, (api) =>
    api.change.reply({ params: { comment: commentId }, payload: { change: changeAt(written.head), id: ReplyId.make(id), body } }))

describe("Agent sessions over the api (section 11)", () => {
  it.effect("opens one session per change: open again joins it, and nobody listens yet", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const first = yield* opened()
        const again = yield* opened()
        const view = yield* latestView

        assert.deepStrictEqual([again, first.chunks, view.session], [first, 1, {
          id: first.session,
          agent: "Claude Code",
          status: { _tag: "Offline", queued: 0 }
        }])
      })
    ))

  it.effect("wait blocks until Send, returns the comments as one event, and the agent works on them (S-36, S-37)", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const { session } = yield* opened()
        yield* writeNit()
        const waiting = yield* Effect.forkChild(waitFor())
        yield* statusIs("Waiting")
        yield* sendAll("s1")
        const { events } = yield* Fiber.join(waiting)
        const view = yield* statusIs("Working")

        assert.deepStrictEqual(events, [{
          type: "review_comments",
          id: EventId.make("s1"),
          session,
          summary: "One nit",
          comments: [{
            id: commentId,
            chunk: view.chunks[0]!.id,
            file: FilePath.make("commit.ts"),
            side: "new",
            lines: { start: 2, end: 3 },
            body: "VersionConflict should carry frameId",
            code: ["if (stale) {", "  throw new VersionConflict()"],
            replies: []
          }]
        }])
        assert.deepStrictEqual([view.comments[0]?.state._tag, view.session?.status], [
          "Sent",
          { _tag: "Working", comments: 1, messages: 0, since: 0 }
        ])
      })
    ))

  it.effect("queues sends while nobody listens and hands them out in order; the next wait acks them; a send with nothing new tells nothing (S-41)", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        yield* opened()
        yield* writeNit()
        yield* api.change.sendToAgent({ params: { comment: commentId }, payload: { change: changeAt(written.head), id: EventId.make("e1") } })
        yield* yourReply("r1", "and log it")
        yield* sendAll("s2")
        const offline = (yield* latestView).session?.status
        const first = yield* waitFor()
        yield* sendAll("s3")
        yield* yourReply("r2", "and test it")
        yield* sendAll("s4")
        const second = yield* waitFor()

        assert.deepStrictEqual(
          [offline, first.events.map((event) => [event.type, event.id]), second.events.map((event) => event.id)],
          [{ _tag: "Offline", queued: 2 }, [["comment", "e1"], ["review_comments", "s2"]], ["s4"]]
        )
      })
    ))

  it.effect("Send to agent hands nothing for a comment that already went or that you resolved (S-38, S-37 rule)", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        yield* opened()
        yield* writeNit()
        const toAgent = (id: string) =>
          api.change.sendToAgent({ params: { comment: commentId }, payload: { change: changeAt(written.head), id: EventId.make(id) } })
        yield* toAgent("e1")
        yield* toAgent("e2")
        yield* api.change.resolve({ params: { comment: commentId }, payload: { change: changeAt(written.head) } })
        yield* toAgent("e3")
        const { events } = yield* waitFor()

        assert.deepStrictEqual(events.map((event) => event.id), ["e1"])
      })
    ))

  it.effect("refuses to delete a comment once it went to the agent, and keeps it", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const change = changeAt(written.head)
        yield* opened()
        yield* writeNit()
        const unsent = (yield* latestView).comments[0]?.deletable
        yield* api.change.sendToAgent({ params: { comment: commentId }, payload: { change, id: EventId.make("e1") } })
        const error = yield* Effect.flip(api.change.deleteComment({ params: { comment: commentId }, payload: { change } }))
        const sent = (yield* latestView).comments[0]

        assert.deepStrictEqual([unsent, error._tag, sent?.deletable, sent?.state._tag], [true, "CommentSent", false, "Sent"])
      })
    ))

  it.effect("the next wait goes from working to waiting without showing the agent offline", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        yield* opened()
        yield* writeNit()
        yield* sendAll("s1")
        yield* waitFor()
        const shown = yield* Ref.make<ReadonlyArray<string>>([])
        yield* (yield* api.change.view()).pipe(
          Stream.runForEach((view) => Ref.update(shown, (tags) => [...tags, view.session?.status._tag ?? "none"])),
          Effect.forkScoped
        )
        yield* statusIs("Working")
        yield* Effect.forkScoped(waitFor())
        yield* statusIs("Waiting")

        assert.notInclude(yield* Ref.get(shown), "Offline")
      }).pipe(Effect.scoped)
    ))

  it.effect("returns nothing when wait times out, and the agent shows offline", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        yield* opened()
        const waiting = yield* Effect.forkChild(waitFor(1_000))
        yield* statusIs("Waiting")
        yield* TestClock.adjust("1 second")

        assert.deepStrictEqual([(yield* Fiber.join(waiting)).events, (yield* statusIs("Offline")).session?.status], [
          [],
          { _tag: "Offline", queued: 0 }
        ])
      })
    ))

  it.effect("the agent's fix makes the comment Addressed; your reply reopens it and it goes out with the next send (S-39)", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        yield* opened()
        yield* writeNit()
        yield* sendAll("s1")
        yield* waitFor()
        yield* agentReply("r1", "fix")
        const addressed = yield* latestView
        yield* yourReply("r2", "Still missing in the retry log")
        const reopened = yield* latestView
        yield* sendAll("s2")
        const { events } = yield* waitFor()

        assert.deepStrictEqual(
          [addressed.comments[0]?.state._tag, addressed.comments[0]?.replies[0]?.author, reopened.comments[0]?.state._tag, reopened.unsent],
          ["Addressed", { _tag: "Agent", name: "Claude Code", reply: { _tag: "Fix", since: written.head, commit: written.head } }, "Open", 1]
        )
        assert.deepStrictEqual(
          events.map((event) => event.type === "review_comments" ? event.comments.map((c) => [c.id, c.replies]) : []),
          [[[commentId, [{ from: "agent", body: "Added frameId" }, { from: "you", body: "Still missing in the retry log" }]]]]
        )
      })
    ))

  it.effect("a fix points at the files when the agent replies, and covers what changed since the comment went out (§10)", () =>
    withCommentRepo((repo) =>
      Effect.gen(function*() {
        yield* opened()
        yield* writeNit()
        yield* sendAll("s1")
        yield* waitFor()
        yield* Ref.set(repo, shifted)
        yield* agentReply("r1", "fix")

        assert.deepStrictEqual((yield* latestView).comments[0]?.replies[0]?.author, {
          _tag: "Agent",
          name: "Claude Code",
          reply: { _tag: "Fix", since: written.head, commit: shifted.head }
        })
      })
    ))

  it.effect("Show fix: the view sizes each fix, and serves its files between the send and the fix", () =>
    withCommentRepo((repo) =>
      Effect.gen(function*() {
        const api = yield* client
        yield* opened()
        yield* writeNit()
        yield* sendAll("s1")
        yield* waitFor()
        yield* Ref.set(repo, shifted)
        yield* agentReply("r1", "fix")
        const { fixes } = (yield* latestView).comments[0]!
        const files = yield* api.change.fix({ params: { reply: ReplyId.make("r1") } })
        const unknown = yield* Effect.flip(api.change.fix({ params: { reply: ReplyId.make("nope") } }))

        assert.deepStrictEqual(fixes, [{ reply: ReplyId.make("r1"), adds: 1, dels: 0, files: 1, elsewhere: 0 }])
        assert.deepStrictEqual(files, [untexted(lineAddedAbove)])
        assert.strictEqual(unknown._tag, "FixNotFound")
      })
    ))

  it.effect("Show fix: a fix that changed nothing has no files", () =>
    withCommentRepo((repo) =>
      Effect.gen(function*() {
        yield* Ref.set(repo, { ...written, diffsSince: new Map([[written.head, { files: [] }]]) })
        yield* opened()
        yield* writeNit()
        yield* sendAll("s1")
        yield* waitFor()
        yield* agentReply("r1", "fix")

        assert.deepStrictEqual((yield* latestView).comments[0]?.fixes, [
          { reply: ReplyId.make("r1"), adds: 0, dels: 0, files: 0, elsewhere: 0 }
        ])
      })
    ))

  it.effect("the agent asks; your reply goes out at once as an answer (S-40)", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const { session } = yield* opened()
        yield* writeNit()
        yield* sendAll("s1")
        yield* waitFor()
        yield* agentReply("r1", "question")
        const asked = (yield* latestView).comments[0]?.state._tag
        yield* yourReply("r2", "3, like the writer")
        const { events } = yield* waitFor()

        assert.deepStrictEqual([asked, events, (yield* latestView).comments[0]?.state._tag], [
          "Asked",
          [{ type: "answer", id: EventId.make("r2"), session, comment: commentId, body: "3, like the writer" }],
          "Sent"
        ])
      })
    ))

  it.effect("refuses an agent reply on a resolved or unknown comment, or with no session (R15, exit 5)", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        yield* writeNit()
        const noSession = yield* Effect.flip(agentReply("r1", "note"))
        yield* opened()
        const unknown = yield* Effect.flip(agentReply("r2", "note", CommentId.make("c-none")))
        yield* api.change.resolve({ params: { comment: commentId }, payload: { change: changeAt(written.head) } })
        const resolved = yield* Effect.flip(agentReply("r3", "fix"))

        assert.deepStrictEqual([noSession._tag, unknown._tag, resolved._tag, (yield* latestView).comments[0]?.replies], [
          "SessionEnded",
          "CommentNotFound",
          "CommentResolved",
          []
        ])
      })
    ))

  it.effect("approving every chunk keeps the session open: the agent still hears what comes next", () =>
    withRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const { session } = yield* opened(first.head)
        for (const chunk of (yield* latestView).chunks) yield* api.change.approve({ payload: approvalOf(chunk, first.head) })
        const approved = yield* latestView
        const waiting = yield* Effect.forkChild(waitFor())
        yield* statusIs("Waiting")
        yield* ask("m-after", { _tag: "Overview" }, changeAt(first.head))
        const { events } = yield* Fiber.join(waiting)

        assert.deepStrictEqual(
          [approved.progress, approved.session?.status._tag, events.map((event) => [event.type, event.session])],
          [{ approved: 2, total: 2 }, "Offline", [["chat", session]]]
        )
      })
    ))

  it.effect("ending the session from stackdiff wakes a waiting agent with session ended, and every wait after", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        yield* opened()
        const waiting = yield* Effect.forkChild(Effect.flip(waitFor()))
        yield* statusIs("Waiting")
        const close = { change: changeAt(written.head), id: EventId.make("e-close") }
        yield* api.session.close({ payload: close })
        yield* api.session.close({ payload: close })

        assert.deepStrictEqual(
          [(yield* Fiber.join(waiting))._tag, (yield* Effect.flip(waitFor()))._tag, (yield* latestView).session?.status],
          ["SessionEnded", "SessionEnded", { _tag: "Ended" }]
        )
      })
    ))

  it.effect("the agent's own close ends the session with nothing left to hear", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        yield* opened()
        yield* api.session.close({ payload: { change: changeAt(written.head), id: EventId.make("e-close") } })

        assert.deepStrictEqual([(yield* latestView).session?.status, (yield* Effect.flip(waitFor()))._tag], [
          { _tag: "Ended" },
          "SessionEnded"
        ])
      })
    ))

  it.effect("reports the session, head and comment counts", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const before = yield* api.session.status()
        const { session } = yield* opened()
        yield* writeNit()
        yield* sendAll("s1")

        assert.deepStrictEqual([before.session, yield* api.session.status()], [null, {
          session: { id: session, agent: "Claude Code", status: { _tag: "Offline", queued: 1 } },
          head: written.head,
          comments: { open: 0, sent: 1, addressed: 0 }
        }])
      })
    ))
})

const ask = (id: string, on: Page, change = changeAt(written.head), about: Anchor | null = null) =>
  Effect.flatMap(client, (api) =>
    api.change.chat({ payload: { change, id: MessageId.make(id), on, about, body: "Why throw instead of rebasing?" } }))

const throwing: Anchor = { path: FilePath.make("commit.ts"), range: { side: "new", start: 2, end: 3 } }

const answer = (id: string, message: string) =>
  Effect.flatMap(client, (api) =>
    api.session.chat({
      params: { message: MessageId.make(message) },
      payload: { change: { branch: "feature", base: "main" }, id: MessageId.make(id), body: "Rebasing needs the edit history" }
    }))

describe("Chat over the api (S-10, R07)", () => {
  it.effect("a chat message reaches the agent at once, the agent answers it, and both stay on the chunk; retries are harmless", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const { session } = yield* opened()
        const [chunk] = (yield* latestView).chunks
        const on: Page = { _tag: "Chunk", id: chunk!.id }
        yield* ask("m1", on)
        yield* ask("m1", on)
        const { events } = yield* waitFor()
        const working = (yield* statusIs("Working")).session?.status
        yield* answer("a1", "m1")
        yield* answer("a1", "m1")
        const view = yield* latestView

        assert.deepStrictEqual(events, [{
          type: "chat",
          id: EventId.make("m1"),
          session,
          message: MessageId.make("m1"),
          chunk: chunk!.id,
          quote: null,
          body: "Why throw instead of rebasing?"
        }])
        assert.deepStrictEqual(working, { _tag: "Working", comments: 0, messages: 1, since: 0 })
        assert.deepStrictEqual(view.chat.map((entry) => [entry.id, entry.on, entry.author, entry.body]), [
          [MessageId.make("m1"), on, { _tag: "You" }, "Why throw instead of rebasing?"],
          [MessageId.make("a1"), on, { _tag: "Agent", name: "Claude Code" }, "Rebasing needs the edit history"]
        ])
        assert.deepStrictEqual([view.comments, view.unsent], [[], 0])
      })
    ))

  it.effect("a message about selected lines carries them to the agent with their code, and keeps them as picked", () =>
    withCommentRepo((repo) =>
      Effect.gen(function*() {
        const { session } = yield* opened()
        const [chunk] = (yield* latestView).chunks
        const on: Page = { _tag: "Chunk", id: chunk!.id }
        yield* commit(repo, shifted)
        yield* ask("m1", on, changeAt(written.head), throwing)
        const { events } = yield* waitFor()
        const [entry] = (yield* latestView).chat

        assert.deepStrictEqual(events, [{
          type: "chat",
          id: EventId.make("m1"),
          session,
          message: MessageId.make("m1"),
          chunk: chunk!.id,
          quote: {
            file: FilePath.make("commit.ts"),
            side: "new",
            lines: { start: 2, end: 3 },
            code: ["if (stale) {", "  throw new VersionConflict()"]
          },
          body: "Why throw instead of rebasing?"
        }])
        assert.deepStrictEqual(entry?.quote, {
          ...throwing,
          commit: written.head,
          lines: ["if (stale) {", "  throw new VersionConflict()"]
        })
      })
    ))

  it("reads a message from a page older than quotes, sent without about, as quoting no lines", () => {
    const sent = { change: changeAt(written.head), id: "m1", on: { _tag: "Overview" }, body: "Why?" }
    assert.deepStrictEqual(Schema.decodeUnknownSync(WriteChat)(sent).about, null)
  })

  it.effect("refuses lines outside the chunk, or on the Overview, and sends nothing", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        yield* opened()
        const [chunk] = (yield* latestView).chunks
        const outside = { ...throwing, range: { side: "new" as const, start: 3, end: 9 } }
        const tooFar = yield* Effect.flip(ask("m1", { _tag: "Chunk", id: chunk!.id }, changeAt(written.head), outside))
        const onOverview = yield* Effect.flip(ask("m2", { _tag: "Overview" }, changeAt(written.head), throwing))

        assert.deepStrictEqual([tooFar._tag, onOverview._tag, (yield* latestView).chat], [
          "RangeNotInChunk",
          "RangeNotInChunk",
          []
        ])
      })
    ))

  it.effect("tells the agent an Overview message has no chunk", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        yield* opened()
        yield* ask("m1", { _tag: "Overview" })
        const { events } = yield* waitFor()

        assert.deepStrictEqual(events.map((event) => event.type === "chat" ? event.chunk : "other"), [null])
      })
    ))

  it.effect("refuses chat without a session or after it ended, and an answer to a message nobody asked", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        const api = yield* client
        const noSession = yield* Effect.flip(ask("m1", { _tag: "Overview" }))
        yield* opened()
        const unknown = yield* Effect.flip(answer("a1", "m-none"))
        yield* api.session.close({ payload: { change: changeAt(written.head), id: EventId.make("e-close") } })
        const ended = yield* Effect.flip(ask("m2", { _tag: "Overview" }))

        assert.deepStrictEqual([noSession._tag, unknown._tag, ended._tag, (yield* latestView).chat], [
          "SessionEnded",
          "MessageNotFound",
          "SessionEnded",
          []
        ])
      })
    ))

  it.effect("answers 409 ChangeMoved to a chat message written against another branch", () =>
    withCommentRepo(() =>
      Effect.gen(function*() {
        yield* opened()
        const error = yield* Effect.flip(ask("m1", { _tag: "Overview" }, changeAt(written.head, "other")))

        assert.deepStrictEqual([error._tag, (yield* latestView).chat], ["ChangeMoved", []])
      })
    ))
})
