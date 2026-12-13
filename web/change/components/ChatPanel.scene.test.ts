import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlCommand } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator, Story } from "effect/ui/testing"
import type { ChatEntry } from "../../../src/domain/chat"
import { ChunkId, CommitSha, ContentHash, FilePath, MessageId, SessionId } from "../../../src/domain/ids"
import type { Page } from "../../../src/domain/review"
import type { AgentStatus } from "../../../src/domain/session"
import type { ChangeView, ChunkSummary } from "../../../src/domain/view"
import { AskInChat, AskInChatMessage, type Asking } from "./AskInChat"
import { clockTime } from "./CommentThread"
import { ChatField, ChatPanelMessage, ChatPanelNoDeps, NewMessageId, SendChat } from "./ChatPanel"
import { JumpToLines, JumpToLinesMessage } from "./JumpToLines"

const chunk = (num: number, id: string): ChunkSummary => ({
  id: ChunkId.make(id),
  hash: ContentHash.make(`hash-${id}`),
  num,
  title: id,
  summary: null,
  dependsOn: [],
  files: [],
  review: { _tag: "Unreviewed" },
  adds: 1,
  dels: 0
})

const commitDraft: Page = { _tag: "Chunk", id: ChunkId.make("commit-draft") }
const head = CommitSha.make("a1c9e2f")
const change = { branch: "feature", base: "main", head }

const viewWith = (status: AgentStatus | null, chat: ReadonlyArray<ChatEntry> = []): ChangeView => ({
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head,
  untracked: [],
  chunker: { _tag: "Plan", agent: "Claude Code" },
  overview: null,
  chunks: [chunk(1, "batch"), chunk(2, "retry"), chunk(4, "commit-draft")],
  totals: { files: 3, adds: 3, dels: 0 },
  progress: { approved: 0, total: 3 },
  comments: [],
  unsent: 0,
  chat,
  session: status === null ? null : { id: SessionId.make("s_7f3a"), agent: "Claude Code", status },
  prs: [],
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "show" },
  lastVisit: null
})

const question: ChatEntry = {
  id: MessageId.make("m1"),
  on: commitDraft,
  author: { _tag: "You" },
  quote: null,
  body: "Why throw on L53–55 instead of rebasing?",
  createdAt: 0
}

const answer: ChatEntry = {
  id: MessageId.make("a1"),
  on: commitDraft,
  author: { _tag: "Agent", name: "Claude Code" },
  quote: null,
  body: "Rebasing needs both versions' edit history, which `commitDraft` doesn't load.\n\nSo a viewer's save is retried, not lost.",
  createdAt: 0
}

const yours = Locator.attr("data-role", "user")
const agents = Locator.attr("data-role", "assistant")

const box = HtmlLocator.role("textbox", { name: "Ask about this chunk…" })
const id = MessageId.make("m-new")
const sendButton = HtmlLocator.role("button", { name: "Send" })

describe("ChatPanel (S-10, aB1sCrO3GJ)", () => {
  it.effect("shows the chunk's chat in order, your question then the agent's answer in paragraphs", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChatPanelNoDeps, { page: commitDraft })
      s.loaded("change", viewWith({ _tag: "Waiting" }, [question, answer]))
        .expect(Locator.className("cm")).toHaveCount(2)
        .expect(Locator.inside(yours, Locator.className("cm-author"))).toHaveText("You")
        .expect(Locator.inside(yours, Locator.className("cm-body"))).toHaveText("Why throw on L53–55 instead of rebasing?")
        .expect(Locator.inside(agents, Locator.className("cm-av"))).toHaveText("C")
        .expect(Locator.inside(agents, Locator.className("cm-author"))).toHaveText("Claude Code")
        .expect(Locator.inside(agents, Locator.className("cm-time"))).toHaveText(clockTime(0))
        .expect(Locator.inside(agents, Locator.tag("p"))).toHaveCount(2)
        .expect(Locator.inside(agents, Locator.tag("code"))).toHaveText("commitDraft")
        .expect(Locator.className("ci-chip")).toHaveText("Chunk 04")
        .expect(Locator.className("ci-hint")).toHaveText("Goes to Claude Code at once. Never to GitHub.")
    }))

  it.effect("sends on Enter at once to the agent, then clears the input", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChatPanelNoDeps, { page: commitDraft })
      s.loaded("change", viewWith({ _tag: "Waiting" }))
        .type(box, "  Why a transaction?  ")
        .keydown(box, "Enter")
        .expectExact(NewMessageId.make())
        .resolve(NewMessageId, ChatPanelMessage.MadeMessageId({ id }))
        .expectExact(SendChat.make({ write: { change, id, on: commitDraft, about: null, body: "Why a transaction?" } }))
        .resolve(SendChat, ChatPanelMessage.SucceededSend())
        .expect(box).toHaveValue("")
    }))

  it.effect("sends when you press Send, with no keyboard needed", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChatPanelNoDeps, { page: commitDraft })
      s.loaded("change", viewWith({ _tag: "Waiting" }))
        .expect(sendButton).toHaveAttribute("aria-disabled", "true")
        .expect(sendButton).toHaveAttribute("title", "Write a message first.")
        .type(box, "Why a transaction?")
        .expect(sendButton).toHaveAttribute("aria-keyshortcuts", "Enter")
        .click(sendButton)
        .resolve(NewMessageId, ChatPanelMessage.MadeMessageId({ id }))
        .expectExact(SendChat.make({ write: { change, id, on: commitDraft, about: null, body: "Why a transaction?" } }))
        .resolve(SendChat, ChatPanelMessage.SucceededSend())
        .expect(box).toHaveValue("")
    }))

  it.effect("Send is off while it sends: a second click or Enter sends nothing more, even before the id is made", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChatPanelNoDeps, { page: commitDraft })
      const sending = HtmlLocator.role("button", { name: "Sending…" })
      const send = SendChat.make({ write: { change, id, on: commitDraft, about: null, body: "Why?" } })
      s.loaded("change", viewWith({ _tag: "Waiting" }))
        .type(box, "Why?")
        .click(sendButton)
        .expectExact(NewMessageId.make())
        .keepPending(NewMessageId.make())
        .keydown(box, "Enter")
        .expectExact(NewMessageId.make())
        .resolve(NewMessageId, ChatPanelMessage.MadeMessageId({ id }))
        .expectExact(send)
        .keepPending(send)
        .expect(sending).toHaveAttribute("aria-busy", "true")
        .click(sending)
        .expectIgnored()
        .keydown(box, "Enter")
        .expectExact(send)
        .resolve(SendChat, ChatPanelMessage.SucceededSend())
    }))

  it.effect("Shift+Enter and an empty message send nothing", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChatPanelNoDeps, { page: commitDraft })
      s.loaded("change", viewWith({ _tag: "Waiting" }))
        .type(box, "first line")
        .keydown(box, "Enter", { shift: true })
        .expectIgnored()
        .type(box, "   ")
        .keydown(box, "Enter")
        .expectExact()
    }))

  it.effect("keeps the message and says so when sending fails, and the retry keeps its id", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChatPanelNoDeps, { page: commitDraft })
      const send = SendChat.make({ write: { change, id, on: commitDraft, about: null, body: "Why?" } })
      s.loaded("change", viewWith({ _tag: "Working", comments: 0, messages: 1, since: 0 }))
        .type(box, "Why?")
        .keydown(box, "Enter")
        .resolve(NewMessageId, ChatPanelMessage.MadeMessageId({ id }))
        .expectExact(send)
        .resolve(SendChat, ChatPanelMessage.FailedSend({ failure: "Unsaved" }))
        .expect(HtmlLocator.role("alert")).toHaveText("Couldn't send. Try again.")
        .expect(box).toHaveValue("Why?")
        .keydown(box, "Enter")
        .expectExact(send)
        .resolve(SendChat, ChatPanelMessage.SucceededSend())
    }))

  const picked = CommitSha.make("0ld5eed")
  const asking: Asking = {
    lines: { path: FilePath.make("src/frames/commit.ts"), range: { side: "new", start: 145, end: 156 }, head: picked },
    text: "Why throw here?"
  }
  const chip = Locator.className("ci-chip")
  const drop = HtmlLocator.role("button", { name: "Drop Chunk 04 · commit.ts L145–156" })

  it.effect("takes lines asked about from a comment box: a chip names them, the text moves in, the input gets focus", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChatPanelNoDeps, { page: commitDraft })
      s.loaded("change", viewWith({ _tag: "Waiting" }))
        .type(box, "Also:")
        .shared(AskInChat, asking)
        .sent(AskInChat, AskInChatMessage.Took())
        .expectExact(HtmlCommand.Focus.make({ ref: ChatField }))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(chip).toHaveText("Chunk 04 · commit.ts L145–156")
        .expect(box).toHaveValue("Also:\nWhy throw here?")
        .click(drop)
        .expect(chip).toHaveText("Chunk 04")
    }))

  it.effect("sends the lines with the next message, at the head they were picked at, then drops the chip", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChatPanelNoDeps, { page: commitDraft })
      const about = { path: asking.lines.path, range: asking.lines.range }
      s.loaded("change", viewWith({ _tag: "Waiting" }))
        .shared(AskInChat, asking)
        .sent(AskInChat, AskInChatMessage.Took())
        .resolve(HtmlCommand.Focus, { found: true })
        .keydown(box, "Enter")
        .resolve(NewMessageId, ChatPanelMessage.MadeMessageId({ id }))
        .expectExact(SendChat.make({ write: { change: { ...change, head: picked }, id, on: commitDraft, about, body: "Why throw here?" } }))
        .resolve(SendChat, ChatPanelMessage.SucceededSend())
        .expect(chip).toHaveText("Chunk 04")
        .expect(box).toHaveValue("")
    }))

  it.effect("shows the lines a message asked about above its text, linked to them in the chunk", () =>
    Effect.gen(function*() {
      const quote = { ...asking.lines, commit: picked, lines: ["throw new VersionConflict()"] }
      const s = yield* HtmlScene.make(ChatPanelNoDeps, { page: commitDraft })
      s.loaded("change", viewWith({ _tag: "Waiting" }, [{ ...question, quote }]))
        .expect(Locator.inside(yours, Locator.className("chat-quote"))).toHaveText("commit.ts L145–156")
        .expect(Locator.inside(yours, Locator.className("chat-quote"))).toHaveAttribute(
          "href",
          "/chunk/commit-draft?file=src%2Fframes%2Fcommit.ts&side=new&lines=145-156"
        )
    }))

  it.effect("asks the diff to show the quoted lines on every click, even the same chip twice", () =>
    Effect.gen(function*() {
      const quote = { ...asking.lines, commit: picked, lines: ["throw new VersionConflict()"] }
      const chip = Locator.inside(yours, Locator.className("chat-quote"))
      const jump = JumpToLinesMessage.Picked({ place: { chunk: ChunkId.make("commit-draft"), path: quote.path, range: quote.range } })
      const s = yield* HtmlScene.make(ChatPanelNoDeps, { page: commitDraft })
      s.loaded("change", viewWith({ _tag: "Waiting" }, [{ ...question, quote }]))
        .click(chip)
        .sent(JumpToLines, jump)
        .click(chip)
        .sent(JumpToLines, jump)
    }))

  it.effect("turns the input off with the reason without a session, and keeps past messages after it ends", () =>
    Effect.gen(function*() {
      const none = yield* HtmlScene.make(ChatPanelNoDeps, { page: commitDraft })
      none.loaded("change", viewWith(null))
        .expect(box).toHaveAttribute("disabled", "")
        .expect(Locator.className("ci-hint")).toHaveText(
          "Chat goes to the coding agent. It's off until an agent opens this review with a plan."
        )
        .expect(sendButton).toHaveAttribute(
          "title",
          "Chat goes to the coding agent. It's off until an agent opens this review with a plan."
        )
      const ended = yield* HtmlScene.make(ChatPanelNoDeps, { page: commitDraft })
      ended.loaded("change", viewWith({ _tag: "Ended" }, [question, answer]))
        .expect(box).toHaveAttribute("disabled", "")
        .expect(Locator.className("ci-hint")).toHaveText("The agent's session ended, so chat is off. Past messages stay here.")
        .expect(Locator.className("cm")).toHaveCount(2)
    }))

  it.effect("holds a removed chunk's chat on chunk 01 when there is no Overview (§12)", () =>
    Effect.gen(function*() {
      const gone = { ...question, on: { _tag: "Chunk" as const, id: ChunkId.make("flush") } }
      const s = yield* HtmlScene.make(ChatPanelNoDeps, { page: { _tag: "Chunk", id: ChunkId.make("batch") } })
      s.loaded("change", viewWith({ _tag: "Waiting" }, [gone]))
        .expect(Locator.className("cm-time")).toHaveText(`${clockTime(0)} · from removed chunk flush`)
    }))
})

describe("ChatPanel update", () => {
  it.effect("sends nothing while no agent listens, even on Enter", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(ChatPanelNoDeps, { page: { _tag: "Overview" } })
      story.loaded("change", viewWith(null))
        .send(ChatPanelMessage.ChangedDraft({ text: "Anyone there?" }))
        .send(ChatPanelMessage.PressedSend())
        .expectExact()
    }))
})
