import { Schema } from "effect"
import { Quote } from "./comments"
import { type CommitSha, MessageId } from "./ids"
import { Page } from "./review"

export const ChatMessage = Schema.Union([
  Schema.TaggedStruct("Asked", {
    id: MessageId,
    on: Page,
    quote: Schema.NullOr(Quote),
    body: Schema.String,
    createdAt: Schema.Int
  }),
  Schema.TaggedStruct("Answered", {
    id: MessageId,
    question: MessageId,
    agent: Schema.String,
    body: Schema.String,
    createdAt: Schema.Int
  })
])
export type ChatMessage = typeof ChatMessage.Type

const ChatAuthor = Schema.Union([
  Schema.TaggedStruct("You", {}),
  Schema.TaggedStruct("Agent", { name: Schema.String })
])

export const ChatEntry = Schema.Struct({
  id: MessageId,
  on: Page,
  author: ChatAuthor,
  quote: Schema.NullOr(Quote),
  body: Schema.String,
  createdAt: Schema.Int
})
export type ChatEntry = typeof ChatEntry.Type

export const chatEntries = (messages: ReadonlyArray<ChatMessage>): ReadonlyArray<ChatEntry> => {
  const asked = new Map(messages.flatMap((message) => message._tag === "Asked" ? [[message.id, message.on] as const] : []))
  return messages.flatMap((message): ReadonlyArray<ChatEntry> => {
    const { id, body, createdAt } = message
    if (message._tag === "Asked") return [{ id, on: message.on, author: { _tag: "You" }, quote: message.quote, body, createdAt }]
    const on = asked.get(message.question)
    return on === undefined ? [] : [{ id, on, author: { _tag: "Agent", name: message.agent }, quote: null, body, createdAt }]
  })
}

export const quotedCommits = (messages: ReadonlyArray<ChatMessage>): ReadonlyArray<CommitSha> =>
  messages.flatMap((message) => message._tag === "Asked" && message.quote !== null ? [message.quote.commit] : [])
