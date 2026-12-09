import { assert, describe, it } from "@effect/vitest"
import { type ChatEntry, chatEntries, type ChatMessage, samePage } from "./chat"
import { ChunkId, MessageId } from "./ids"
import type { Page } from "./review"

const commitDraft: Page = { _tag: "Chunk", id: ChunkId.make("commit-draft") }
const retry: Page = { _tag: "Chunk", id: ChunkId.make("retry") }
const overview: Page = { _tag: "Overview" }

const asked = (id: string, on: Page): ChatMessage => ({
  _tag: "Asked",
  id: MessageId.make(id),
  on,
  body: `asked ${id}`,
  createdAt: 1
})

const answered = (id: string, question: string): ChatMessage => ({
  _tag: "Answered",
  id: MessageId.make(id),
  question: MessageId.make(question),
  agent: "Claude Code",
  body: `answered ${id}`,
  createdAt: 2
})

const you = (id: string, on: Page): ChatEntry => ({ id: MessageId.make(id), on, author: { _tag: "You" }, body: `asked ${id}`, createdAt: 1 })

const agent = (id: string, on: Page): ChatEntry => ({
  id: MessageId.make(id),
  on,
  author: { _tag: "Agent", name: "Claude Code" },
  body: `answered ${id}`,
  createdAt: 2
})

describe("chatEntries (S-10, R07)", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<ChatMessage>, ReadonlyArray<ChatEntry>]> = [
    ["no chat yet", [], []],
    ["your question stays on the page you asked it on", [asked("m1", commitDraft)], [you("m1", commitDraft)]],
    ["the agent's answer shows on its question's page", [asked("m1", retry), answered("a1", "m1")], [you("m1", retry), agent("a1", retry)]],
    ["the Overview has a chat of its own", [asked("m1", overview), answered("a1", "m1")], [you("m1", overview), agent("a1", overview)]],
    [
      "messages keep the order they were written in, across pages",
      [asked("m1", commitDraft), asked("m2", overview), answered("a2", "m2"), answered("a1", "m1")],
      [you("m1", commitDraft), you("m2", overview), agent("a2", overview), agent("a1", commitDraft)]
    ],
    ["two answers to one question both show", [asked("m1", retry), answered("a1", "m1"), answered("a2", "m1")], [
      you("m1", retry),
      agent("a1", retry),
      agent("a2", retry)
    ]],
    ["an answer to a question that isn't there shows nowhere", [answered("a1", "m-none")], []]
  ]

  for (const [name, messages, expected] of cases) {
    it(name, () => assert.deepStrictEqual(chatEntries(messages), expected))
  }
})

describe("samePage", () => {
  const cases: ReadonlyArray<readonly [Page, Page, boolean]> = [
    [overview, overview, true],
    [commitDraft, commitDraft, true],
    [commitDraft, retry, false],
    [overview, commitDraft, false],
    [commitDraft, overview, false]
  ]

  for (const [a, b, same] of cases) {
    it(`${JSON.stringify(a)} and ${JSON.stringify(b)}: ${same}`, () => assert.strictEqual(samePage(a, b), same))
  }
})
