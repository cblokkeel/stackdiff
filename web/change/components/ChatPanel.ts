import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { WriteChat } from "../../../src/api/Api"
import { type Anchor, Place, type Quote } from "../../../src/domain/comments"
import { type FilePath, MessageId } from "../../../src/domain/ids"
import { Page } from "../../../src/domain/review"
import { changeAt, type ChangeView, type ChatLine, chatOn, listeningAgent } from "../../../src/domain/view"
import { CodeText } from "../../components/CodeText"
import { ChatInput } from "../../kit/ChatInput"
import { ChatMessage } from "../../kit/ChatMessage"
import { linesHref } from "../../routes"
import { twoDigits } from "../../kit/ChunkRow"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient, settleWrite, WriteFailure } from "../services/ApiClient"
import { AskInChat, AskInChatMessage, Asking, PickedLines } from "./AskInChat"
import { clockTime, rangeLabel } from "./CommentThread"
import { JumpToLines, JumpToLinesMessage } from "./JumpToLines"
import "./ChatPanel.css"

const ChatFailure = Schema.Literals([...WriteFailure.literals, "RangeNotInChunk"])
type ChatFailure = typeof ChatFailure.Type

export const ChatPanelMessage = UiSchema.TaggedEnum({
  ChangedDraft: { text: Schema.String },
  GotAsk: { asking: Asking },
  DroppedLines: {},
  PressedSend: {},
  MadeMessageId: { id: MessageId },
  SucceededSend: {},
  FailedSend: { failure: ChatFailure },
  PickedQuote: { place: Place }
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
        Effect.catchTag("RangeNotInChunk", () => Effect.succeed(ChatPanelMessage.FailedSend({ failure: "RangeNotInChunk" }))),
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
  Unsaved: "Couldn't send. Try again.",
  RangeNotInChunk: "These lines aren't all in this chunk. Drop them, or pick lines inside one hunk."
} satisfies Record<ChatFailure, string>

export const chatOff = (view: ChangeView) => {
  if (listeningAgent(view) !== null) return null
  return view.session === null
    ? "Chat goes to the coding agent. It's off until an agent opens this review with a plan."
    : "The agent's session ended, so chat is off. Past messages stay here."
}

export const ChatField = Html.ref("ChatField", "textarea")

const fileName = (path: FilePath) => path.slice(path.lastIndexOf("/") + 1)

const linesLabel = (lines: Anchor) =>
  `${fileName(lines.path)} ${rangeLabel(lines.range)}`

const withText = (draft: string, text: string) => [draft.trim(), text].filter((part) => part !== "").join("\n")

const contextOf = (view: ChangeView, page: Page) => {
  if (page._tag === "Overview") return "Overview · whole change"
  const chunk = view.chunks.find((candidate) => candidate.id === page.id)
  return chunk === undefined ? "Removed chunk" : `Chunk ${twoDigits(chunk.num)}`
}

const fromNote = (from: Page | null) => {
  if (from === null) return ""
  return from._tag === "Overview" ? " · from the Overview" : ` · from removed chunk ${from.id}`
}

const QuoteChip = (h: Html.H<ChatPanelMessage>, line: ChatLine, quote: Quote) =>
  line.on._tag === "Chunk" && line.from === null
    ? h.a.class("chat-quote").attr("href", linesHref(line.on.id, quote)).attr("title", `Show ${quote.path} ${rangeLabel(quote.range)}`)
      .on("click", ChatPanelMessage.PickedQuote({ place: { chunk: line.on.id, path: quote.path, range: quote.range } }))
      .children(linesLabel(quote))
    : h.span.class("chat-quote").attr("title", quote.path).children(linesLabel(quote))

const Line = (h: Html.H<ChatPanelMessage>, line: ChatLine) => {
  const time = `${clockTime(line.createdAt)}${fromNote(line.from)}`
  const body = [
    line.quote !== null && QuoteChip(h, line, line.quote),
    ...line.body.split(/\n\s*\n/).map((paragraph) => h.p(CodeText(h, paragraph)))
  ]
  return line.author._tag === "You"
    ? ChatMessage(h, { role: "user", initials: "Y", author: "You", time, body })
    : ChatMessage(h, { role: "assistant", initials: line.author.name.slice(0, 1), author: line.author.name, time, body })
}

const Panel = (h: Html.H<ChatPanelMessage>, view: ChangeView, page: Page, model: {
  readonly draft: string
  readonly lines: PickedLines | null
  readonly sending: boolean
  readonly failed: ChatFailure | null
}) => {
  const lines = chatOn(view, page)
  const agent = listeningAgent(view)
  const off = chatOff(view)
  const context = contextOf(view, page)
  const about = page._tag === "Overview" ? "the whole change" : "this chunk"
  return h.section.class("chat").attr("aria-label", "Chat").children(
    h.div.class("chat-scroll").children(
      h.div.class("chat-lines").children(
        lines.length === 0 && agent !== null && h.p.class("chat-empty").children(`Ask ${agent} about ${about}. The answer shows here.`),
        lines.map((line) => h.div.key(line.id).children(Line(h, line)))
      )
    ),
    h.div.class("chat-compose").children(
      ChatInput(h, {
        ...(model.lines === null
          ? { context }
          : { context: `${context} · ${linesLabel(model.lines)}`, onDropContext: ChatPanelMessage.DroppedLines() }),
        placeholder: page._tag === "Overview" ? "Ask how the chunks connect…" : "Ask about this chunk…",
        hint: off ?? `Goes to ${agent} at once. Never to GitHub.`,
        value: model.draft,
        off: off !== null,
        sending: model.sending,
        field: ChatField,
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
  model: Schema.Struct({
    draft: Schema.String,
    lines: Schema.NullOr(PickedLines),
    id: Schema.NullOr(MessageId),
    sending: Schema.Boolean,
    failed: Schema.NullOr(ChatFailure)
  }),
  message: ChatPanelMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } },
  reads: {
    asking: {
      provider: AskInChat,
      onChange: (asking) => asking === null ? undefined : ChatPanelMessage.GotAsk({ asking })
    }
  }
}).make({
  init: () => ({ draft: "", lines: null, id: null, sending: false, failed: null }),
  update: ($, message) => {
    const view = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value : undefined
    const body = $.model.draft.trim()
    const ready = view !== undefined && listeningAgent(view) !== null && body !== "" ? view : undefined
    const send = (id: MessageId) => {
      if (ready === undefined) return $.evolve({ id, sending: false })
      const { lines } = $.model
      const change = lines === null ? changeAt(ready) : { ...changeAt(ready), head: lines.head }
      const about = lines === null ? null : { path: lines.path, range: lines.range }
      return $.evolve({ id, sending: true, failed: null }).run(SendChat.make({ write: { change, id, on: $.props.page, about, body } }))
    }
    return ChatPanelMessage.match(message, {
      ChangedDraft: ({ text }) => $.evolve({ draft: text }),
      GotAsk: ({ asking }) =>
        $.evolve({ lines: asking.lines, draft: withText($.model.draft, asking.text), failed: null })
          .send(AskInChat, AskInChatMessage.Took())
          .run(HtmlCommand.Focus.make({ ref: ChatField }).pipe(Command.asNoop)),
      DroppedLines: () => $.evolve({ lines: null, failed: null }),
      PickedQuote: ({ place }) => $.send(JumpToLines, JumpToLinesMessage.Picked({ place })),
      PressedSend: () => {
        if (ready === undefined || $.model.sending) return $.model
        return $.model.id === null ? $.evolve({ sending: true }).run(NewMessageId.make()) : send($.model.id)
      },
      MadeMessageId: ({ id }) => send(id),
      SucceededSend: () => $.evolve({ draft: "", lines: null, id: null, sending: false }),
      FailedSend: ({ failure }) => $.evolve({ sending: false, failed: failure })
    })
  },
  view: (h, model) =>
    AsyncResult.isSuccess(h.queries.change)
      ? Panel(h, h.queries.change.value, h.props.page, model)
      : h.section.class("chat").attr("aria-label", "Chat")
})

export const ChatPanel = ChatPanelNoDeps.pipe(
  Component.provide(Layer.mergeAll(LiveChange.layer, SendChat.layer).pipe(Layer.provide(ApiClient.layer)))
)
