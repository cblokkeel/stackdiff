import { Effect, Layer, Schema } from "effect"
import { Command, Component, Mount, UiSchema } from "effect/ui"
import { Html, HtmlKeyboard } from "effect/ui/html"
import { LineRange } from "../../../src/domain/comments"
import { ChunkId, CommentId, FilePath } from "../../../src/domain/ids"
import { ChangeAt } from "../../../src/domain/review"
import { Button } from "../../kit/Button"
import { ApiClient, settleWrite, WriteFailure } from "../services/ApiClient"
import { AskInChat, AskInChatMessage } from "./AskInChat"
import "./CommentComposer.css"
import { rangeLabel } from "./CommentThread"

const ComposerFailure = Schema.Literals([...WriteFailure.literals, "RangeNotInChunk"])
type ComposerFailure = typeof ComposerFailure.Type

export const CommentComposerMessage = UiSchema.TaggedEnum({
  MadeDraftId: { id: CommentId },
  ChangedBody: { text: Schema.String },
  Submitted: {},
  Cancelled: {},
  PressedAskInChat: {},
  SucceededComment: {},
  FailedComment: { failure: ComposerFailure }
})
type CommentComposerMessage = typeof CommentComposerMessage.Type

export const CommentComposerEvents = UiSchema.TaggedEnum({ Closed: {} })

export class WriteComment extends Command.Service<WriteComment>()("stackdiff/web/change/WriteComment", {
  args: { change: ChangeAt, id: CommentId, chunk: ChunkId, path: FilePath, range: LineRange, body: Schema.String },
  success: CommentComposerMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return (payload) =>
      api.change.comment({ payload }).pipe(
        Effect.catchTag("RangeNotInChunk", () =>
          Effect.succeed(CommentComposerMessage.FailedComment({ failure: "RangeNotInChunk" }))),
        settleWrite<CommentComposerMessage>({
          saved: CommentComposerMessage.SucceededComment(),
          failed: (failure) => CommentComposerMessage.FailedComment({ failure })
        })
      )
  }))
}

export const NewCommentId = Command.make(
  "NewCommentId",
  {},
  () => Effect.sync(() => CommentComposerMessage.MadeDraftId({ id: CommentId.make(crypto.randomUUID()) }))
)

export const nextFrame = Effect.callback<void>((resume) => {
  const frame = requestAnimationFrame(() => resume(Effect.void))
  return Effect.sync(() => cancelAnimationFrame(frame))
})

export const FocusOnceShown = Mount.make("FocusOnceShown", {}, (node: HTMLTextAreaElement) =>
  nextFrame.pipe(
    Effect.andThen(Effect.sync(() => node.focus())),
    Effect.as(Component.noop)
  ))

const failureNote = {
  ChangeMoved: "The branch changed before your comment was saved. Nothing was saved.",
  Unsaved: "Couldn't save your comment. Press ⌘↵ to try again.",
  RangeNotInChunk: "These lines aren't all in this chunk. Select lines inside one hunk."
} satisfies Record<ComposerFailure, string>

export const CommentComposerNoDeps = Html.component({
  name: "CommentComposer",
  props: Schema.Struct({
    change: ChangeAt,
    chunk: ChunkId,
    path: FilePath,
    range: LineRange,
    chatOff: Schema.NullOr(Schema.String)
  }),
  model: Schema.Struct({
    id: Schema.NullOr(CommentId),
    body: Schema.String,
    saving: Schema.Boolean,
    failed: Schema.NullOr(ComposerFailure)
  }),
  message: CommentComposerMessage,
  events: CommentComposerEvents
}).make({
  init: ($) => $.set({ id: null, body: "", saving: false, failed: null }).run(NewCommentId.make()),
  update: {
    MadeDraftId: ($, { id }) => $.evolve({ id }),
    ChangedBody: ($, { text }) => $.evolve({ body: text }),
    Submitted: ($) => {
      const { id, saving } = $.model
      const body = $.model.body.trim()
      if (body === "" || saving || id === null) return $.model
      const { change, chunk, path, range } = $.props
      return $.evolve({ saving: true, failed: null }).run(WriteComment.make({ change, id, chunk, path, range, body }))
    },
    Cancelled: ($) => $.emit(CommentComposerEvents.Closed()),
    PressedAskInChat: ($) => {
      const { change, path, range, chatOff } = $.props
      if (chatOff !== null) return $.model
      const asking = { lines: { path, range, head: change.head }, text: $.model.body.trim() }
      return $.send(AskInChat, AskInChatMessage.Asked({ asking })).emit(CommentComposerEvents.Closed())
    },
    SucceededComment: ($) => $.evolve({ saving: false, body: "" }).emit(CommentComposerEvents.Closed()),
    FailedComment: ($, { failure }) => $.evolve({ saving: false, failed: failure })
  },
  view: (h, model) =>
    h.form.class("composer").attr("aria-label", `Comment on ${rangeLabel(h.props.range)}`)
      .on("submit", CommentComposerMessage.Submitted())
      .children(
        h.div.class("composer-head").children(
          h.span.class("composer-title").children("New comment"),
          h.span.class("composer-range").children(rangeLabel(h.props.range))
        ),
        h.textarea.class("composer-input").attr("aria-label", "Comment").attr("rows", "3")
          .attr("placeholder", "Leave a comment on these lines…")
          .value(model.body)
          .onMount(FocusOnceShown())
          .on("input", ({ value }) => CommentComposerMessage.ChangedBody({ text: value }))
          .on(
            "keydown",
            HtmlKeyboard.shortcuts([
              { key: "Escape", message: CommentComposerMessage.Cancelled(), whileTyping: true },
              { key: "Enter", mod: true, message: CommentComposerMessage.Submitted(), whileTyping: true }
            ])
          ),
        model.failed !== null && h.p.class("composer-error").attr("role", "alert").children(failureNote[model.failed]),
        h.div.class("composer-foot").children(
          h.span.class("composer-note").children("Stays on this machine until you send it."),
          Button(h, {
            tone: "ghost",
            label: "Ask in chat",
            onClick: CommentComposerMessage.PressedAskInChat(),
            ...(h.props.chatOff === null ? {} : { disabled: h.props.chatOff })
          }),
          Button(h, { tone: "ghost", label: "Cancel", kbd: "Esc", onClick: CommentComposerMessage.Cancelled() }),
          h.button.class("btn").attr("type", "submit").attr("data-tone", "primary").children(
            h.span.class("btn-label").children(model.saving ? "Saving…" : "Comment"),
            h.span.class("btn-kbd").attr("aria-hidden", "true").children("⌘↵")
          )
        )
      )
})

export const CommentComposer = CommentComposerNoDeps.pipe(
  Component.provide(WriteComment.layer.pipe(Layer.provide(ApiClient.layer)))
)
