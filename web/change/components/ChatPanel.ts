import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { WriteChat } from "../../../src/api/Api"
import { MessageId } from "../../../src/domain/ids"
import { Page } from "../../../src/domain/review"
import { changeAt, type ChangeView, type ChatLine, chatOn, listeningAgent } from "../../../src/domain/view"
import { CodeText } from "../../components/CodeText"
import { ChatInput } from "../../kit/ChatInput"
import { ChatMessage } from "../../kit/ChatMessage"
import { twoDigits } from "../../kit/ChunkRow"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient, settleWrite, WriteFailure } from "../services/ApiClient"
import { clockTime } from "./CommentThread"
import "./ChatPanel.css"

export const ChatPanelMessage = UiSchema.TaggedEnum({
  ChangedDraft: { text: Schema.String },
  PressedSend: {},
  MadeMessageId: { id: MessageId },
  SucceededSend: {},
  FailedSend: { failure: WriteFailure }
})
type ChatPanelMessage = typeof ChatPanelMessage.Type

export class SendChat extends Command.Service<SendChat>()("stackdiff/web/change/SendChat", {
  args: { write: WriteChat },
  success: ChatPanelMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ write }) =>
      api.change.chat({ payload: write }).pipe(
        settleWrite<ChatPanelMessage>({
          saved: ChatPanelMessage.SucceededSend(),
          failed: (failure) => ChatPanelMessage.FailedSend({ failure })
        })
      )
  }))
}

export const NewMessageId = Command.make(
  "NewMessageId",
  {},
  () => Effect.sync(() => ChatPanelMessage.MadeMessageId({ id: MessageId.make(crypto.randomUUID()) }))
)

const failureNote = {
  ChangeMoved: "The branch changed before this was sent. Nothing was sent.",
  Unsaved: "Couldn't send. Press Enter to try again."
} satisfies Record<WriteFailure, string>

const offReason = (view: ChangeView) =>
  view.session === null
    ? "Chat goes to the coding agent. It's off until an agent opens this review with a plan."
    : "The agent's session ended, so chat is off. Past messages stay here."

const contextOf = (view: ChangeView, page: Page) => {
  if (page._tag === "Overview") return "Overview · whole change"
  const chunk = view.chunks.find((candidate) => candidate.id === page.id)
  return chunk === undefined ? "Removed chunk" : `Chunk ${twoDigits(chunk.num)}`
}

const fromNote = (from: Page | null) => {
  if (from === null) return ""
  return from._tag === "Overview" ? " · from the Overview" : ` · from removed chunk ${from.id}`
}

const Line = <M>(h: Html.H<M>, line: ChatLine) => {
  const time = `${clockTime(line.createdAt)}${fromNote(line.from)}`
  const body = line.body.split(/\n\s*\n/).map((paragraph) => h.p(CodeText(h, paragraph)))
  return line.author._tag === "You"
    ? ChatMessage(h, { role: "user", initials: "Y", author: "You", time, body })
    : ChatMessage(h, { role: "assistant", initials: line.author.name.slice(0, 1), author: line.author.name, time, body })
}

const Panel = (h: Html.H<ChatPanelMessage>, view: ChangeView, page: Page, model: {
  readonly draft: string
  readonly failed: WriteFailure | null
}) => {
  const lines = chatOn(view, page)
  const agent = listeningAgent(view)
  const about = page._tag === "Overview" ? "the whole change" : "this chunk"
  return h.aside.class("chat").attr("aria-label", "Chat").children(
    h.header.class("chat-head").children(h.h2.class("chat-title").children("Chat")),
    h.div.class("chat-scroll").children(
      h.div.class("chat-lines").children(
        lines.length === 0 && agent !== null && h.p.class("chat-empty").children(`Ask ${agent} about ${about}. The answer shows here.`),
        lines.map((line) => h.div.key(line.id).children(Line(h, line)))
      )
    ),
    h.div.class("chat-compose").children(
      ChatInput(h, {
        context: contextOf(view, page),
        placeholder: page._tag === "Overview" ? "Ask how the chunks connect…" : "Ask about this chunk…",
        hint: agent === null ? offReason(view) : `Goes to ${agent} at once. Never to GitHub.`,
        value: model.draft,
        off: agent === null,
        onInput: (text) => ChatPanelMessage.ChangedDraft({ text }),
        onSend: ChatPanelMessage.PressedSend()
      }),
      model.failed !== null && h.p.class("chat-error").attr("role", "alert").children(failureNote[model.failed])
    )
  )
}

export const ChatPanelNoDeps = Html.component({
  name: "ChatPanel",
  props: Schema.Struct({ page: Page }),
  model: Schema.Struct({ draft: Schema.String, id: Schema.NullOr(MessageId), failed: Schema.NullOr(WriteFailure) }),
  message: ChatPanelMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: () => ({ draft: "", id: null, failed: null }),
  update: ($, message) => {
    const view = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value : undefined
    const body = $.model.draft.trim()
    const ready = view !== undefined && listeningAgent(view) !== null && body !== "" ? view : undefined
    const send = (id: MessageId) =>
      ready === undefined
        ? $.evolve({ id })
        : $.evolve({ id, failed: null }).run(SendChat.make({ write: { change: changeAt(ready), id, on: $.props.page, about: null, body } }))
    return ChatPanelMessage.match(message, {
      ChangedDraft: ({ text }) => $.evolve({ draft: text }),
      PressedSend: () => {
        if (ready === undefined) return $.model
        return $.model.id === null ? $.run(NewMessageId.make()) : send($.model.id)
      },
      MadeMessageId: ({ id }) => send(id),
      SucceededSend: () => $.evolve({ draft: "", id: null }),
      FailedSend: ({ failure }) => $.evolve({ failed: failure })
    })
  },
  view: (h, model) =>
    AsyncResult.isSuccess(h.queries.change)
      ? Panel(h, h.queries.change.value, h.props.page, model)
      : h.aside.class("chat").attr("aria-label", "Chat")
})

export const ChatPanel = ChatPanelNoDeps.pipe(
  Component.provide(Layer.mergeAll(LiveChange.layer, SendChat.layer).pipe(Layer.provide(ApiClient.layer)))
)
