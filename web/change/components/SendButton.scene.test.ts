import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommitSha, ContentHash, FilePath, SendId, SessionId } from "../../../src/domain/ids"
import type { ChangeView, ChunkSummary } from "../../../src/domain/view"
import { NewSendId, SendButtonMessage, SendButtonNoDeps, SendComments } from "./SendButton"
import { commitChunk, openAt } from "./testComments"

const chunk = (num: number): ChunkSummary => ({
  id: ChunkId.make(`file:${num}.ts`),
  hash: ContentHash.make(`hash-${num}`),
  num,
  title: `${num}.ts`,
  summary: null,
  dependsOn: [],
  files: [{ _tag: "Modified", path: FilePath.make(`${num}.ts`), adds: 1, dels: 0 }],
  review: { _tag: "Unreviewed" },
  adds: 1,
  dels: 0
})

const a1c9 = CommitSha.make("a1c9e2f0000")
const unsentAt = (id: string, line: number, chunk = commitChunk) => {
  const comment = openAt(id, line, line)
  return { ...comment, chunk, unsent: true, state: { _tag: "Open" as const, place: { chunk, path: comment.path, range: comment.range } } }
}
const otherChunk = ChunkId.make("file:2.ts")

const view: ChangeView = {
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head: a1c9,
  untracked: [],
  chunker: { _tag: "PerFile" },
  overview: null,
  chunks: [chunk(1), chunk(2)],
  totals: { files: 2, adds: 2, dels: 0 },
  progress: { approved: 0, total: 2 },
  comments: [unsentAt("c1", 2), unsentAt("c2", 3), unsentAt("c3", 4, otherChunk)],
  unsent: 3,
  chat: [],
  session: null,
  prs: [],
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "show" },
  lastVisit: null
}

const allSent = { ...view, comments: view.comments.map((comment) => ({ ...comment, unsent: false })), unsent: 0 }

const inDialog = (name: RegExp) => Locator.inside(HtmlLocator.role("dialog"), HtmlLocator.role("button", { name }))

const sendId = SendId.make("send-1")
const change = { branch: "feature", base: "main", head: a1c9 }

const mountedFor = (chunk: ChunkId | null) =>
  Effect.map(HtmlScene.make(SendButtonNoDeps, { chunk }), (s) =>
    s.expectExact(NewSendId.make()).resolve(NewSendId, SendButtonMessage.MadeSendId({ id: sendId })))

const mounted = mountedFor(null)

describe("SendButton in the top bar", () => {
  it.effect("S-16: S opens the send dialog, and sending carries the summary", () =>
    Effect.gen(function*() {
      const summary = HtmlLocator.role("textbox", { name: "Summary (optional)" })
      const s = yield* mounted
      s.loaded("change", view)
        .expect(HtmlLocator.role("button", { name: /^Send all 3/ })).toExist()
        .fireDocument("keydown", { key: "s" })
        .expect(HtmlLocator.role("heading", { name: "Send 3 open comments" })).toExist()
        .type(summary, " Two nits ")
        .click(inDialog(/Send comments/))
        .expectExact(SendComments.make({ id: sendId, change, summary: "Two nits", chunk: null }))
        .resolve(SendComments, SendButtonMessage.SucceededSend())
        .resolve(NewSendId, SendButtonMessage.MadeSendId({ id: SendId.make("send-2") }))
        .expect(HtmlLocator.role("heading", { name: "Send 3 open comments" })).toHaveCount(0)
    }))

  it.effect("S-37: in a session the dialog says the comments go to the agent", () =>
    Effect.gen(function*() {
      const session = { id: SessionId.make("s_7f3a"), agent: "Claude Code", status: { _tag: "Waiting" as const } }
      const s = yield* mounted
      s.loaded("change", { ...view, session })
        .fireDocument("keydown", { key: "s" })
        .expect(Locator.className("dlg-note")).toHaveText("Goes to Claude Code on this machine, when it next listens.")
    }))

  it.effect("has no Send button, and ignores S, when every open comment was sent", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", allSent)
        .expect(HtmlLocator.role("button", { name: /^Send/ })).toHaveCount(0)
        .fireDocument("keydown", { key: "s" })
        .expectExact()
    }))

  it.effect("says so when the send could not be saved, and keeps the dialog open", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", view)
        .fireDocument("keydown", { key: "s" })
        .click(inDialog(/Send comments/))
        .resolve(SendComments, SendButtonMessage.FailedWrite({ failure: "Unsaved" }))
        .expect(Locator.inside(HtmlLocator.role("dialog"), HtmlLocator.role("alert"))).toHaveText("Couldn't save. Try again.")
    }))

  it.effect("ignores S while typing", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", view)
        .fireDocument("keydown", { key: "s", editable: true })
        .expectIgnored()
    }))

  it.effect("S-19: once the PR merged, Send is off, with the reason", () =>
    Effect.gen(function*() {
      const s = yield* mounted
      s.loaded("change", { ...view, verdict: { _tag: "Locked", reason: "#1290 merged" } })
        .expect(HtmlLocator.role("button", { name: /^Send all/ })).toHaveAttribute("title", "#1290 merged: the review is read-only")
        .fireDocument("keydown", { key: "s" })
        .expectExact()
        .expect(HtmlLocator.role("dialog")).toHaveCount(0)
    }))
})

describe("SendButton on a chunk", () => {
  it.effect("counts and sends only the chunk's unsent comments", () =>
    Effect.gen(function*() {
      const s = yield* mountedFor(commitChunk)
      s.loaded("change", view)
        .click(HtmlLocator.role("button", { name: "Send 2 from this chunk" }))
        .expect(HtmlLocator.role("heading", { name: "Send 2 open comments from this chunk" })).toExist()
        .click(inDialog(/Send comments/))
        .expectExact(SendComments.make({ id: sendId, change, summary: null, chunk: commitChunk }))
        .resolve(SendComments, SendButtonMessage.SucceededSend())
        .resolve(NewSendId, SendButtonMessage.MadeSendId({ id: SendId.make("send-2") }))
    }))

  it.effect("has no button when the chunk has nothing unsent", () =>
    Effect.gen(function*() {
      const s = yield* mountedFor(ChunkId.make("file:1.ts"))
      s.loaded("change", view)
        .expect(HtmlLocator.role("button", { name: /^Send/ })).toHaveCount(0)
    }))
})
