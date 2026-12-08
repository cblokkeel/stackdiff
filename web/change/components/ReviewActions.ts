import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { ApprovalId, ChunkId, CommitSha, ContentHash, SendId } from "../../../src/domain/ids"
import { approveCheck, ChangeAt } from "../../../src/domain/review"
import { changeAt, type ChangeView, type ChunkSummary } from "../../../src/domain/view"
import { Button } from "../../kit/Button"
import { twoDigits } from "../../kit/ChunkRow"
import { ConfirmDialog } from "../../kit/Dialog"
import { Tag } from "../../kit/Tag"
import { AppNavigation } from "../../routes"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient, settleWrite, WriteFailure } from "../services/ApiClient"
import "./ReviewActions.css"

const Seen = Schema.Struct({
  head: CommitSha,
  chunks: Schema.Array(Schema.Struct({ id: ChunkId, hash: ContentHash }))
})
type Seen = typeof Seen.Type

const Open = Schema.Literals(["none", "send", "approve"])

const Summary = Schema.NullOr(Schema.String)

export const ReviewActionsMessage = UiSchema.TaggedEnum({
  SawChange: { seen: Seen },
  PressedSend: {},
  PressedApprove: {},
  ChangedSummary: { text: Schema.String },
  ConfirmedSend: {},
  ConfirmedApprove: { approved: CommitSha },
  PressedReviewChanges: {},
  ClosedDialog: {},
  SucceededWrite: {},
  FailedWrite: { failure: WriteFailure }
})
type ReviewActionsMessage = typeof ReviewActionsMessage.Type

const settle = settleWrite<ReviewActionsMessage>({
  saved: ReviewActionsMessage.SucceededWrite(),
  failed: (failure) => ReviewActionsMessage.FailedWrite({ failure })
})

export class SendComments extends Command.Service<SendComments>()("stackdiff/web/change/SendComments", {
  args: { change: ChangeAt, summary: Summary },
  success: ReviewActionsMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ change, summary }) => {
      const id = SendId.make(crypto.randomUUID())
      return api.change.send({ payload: { change, id, summary } }).pipe(settle)
    }
  }))
}

export class ApproveChange extends Command.Service<ApproveChange>()("stackdiff/web/change/ApproveChange", {
  args: { change: ChangeAt, approved: CommitSha, summary: Summary },
  success: ReviewActionsMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ change, approved, summary }) => {
      const id = ApprovalId.make(crypto.randomUUID())
      return api.change.approve({ payload: { change, id, approved, summary } }).pipe(settle)
    }
  }))
}

const seenOf = (view: ChangeView): Seen => ({
  head: view.head,
  chunks: view.chunks.map((chunk) => ({ id: chunk.id, hash: chunk.hash }))
})

const shortSha = (sha: string) => sha.slice(0, 7)

export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

const nums = (chunks: ReadonlyArray<ChunkSummary>) => chunks.map((chunk) => twoDigits(chunk.num)).join(", ")

const summaryOf = (text: string) => text.trim() === "" ? null : text.trim()

const failureNote = {
  ChangeMoved: "The branch changed before this was saved. Nothing was saved.",
  Unsaved: "Couldn't save. Try again."
} satisfies Record<WriteFailure, string>

const ChunkList = <M>(h: Html.H<M>, label: string, chunks: ReadonlyArray<ChunkSummary>) =>
  h.section.class("ra-list").attr("aria-label", label).children(
    h.div.class("ra-list-head").children(h.span(label), h.span(plural(chunks.length, "chunk", "chunks"))),
    h.ul.class("ra-rows").children(
      chunks.map((chunk) =>
        h.li.key(chunk.id).class("ra-row").children(
          h.span.class("ra-num").children(twoDigits(chunk.num)),
          h.span.class("ra-title").children(chunk.title),
          Tag(h, { tone: "neutral", label: chunk.review._tag === "Changed" ? "Changed" : "Unreviewed" })
        )
      )
    )
  )

const SummaryField = <M>(h: Html.H<M>, text: string, change: (text: string) => M) =>
  h.label.class("ra-summary").children(
    h.span.class("ra-summary-label").children("Summary (optional)"),
    h.textarea.class("ra-summary-input").attr("rows", "2").value(text).on("input", ({ value }) => change(value))
  )

const SubmitButton = <M>(h: Html.H<M>, label: string, onClick: M) =>
  Button(h, { tone: "primary", label, kbd: "⌘↵", onClick })

const FailureNote = <M>(h: Html.H<M>, failed: WriteFailure | null) =>
  failed !== null && h.p.class("ra-error").attr("role", "alert").children(failureNote[failed])

const changeSummary = (text: string) => ReviewActionsMessage.ChangedSummary({ text })

const ApproveDialog = (h: Html.H<ReviewActionsMessage>, input: {
  readonly open: boolean
  readonly view: ChangeView
  readonly seen: Seen
  readonly check: ReturnType<typeof approveCheck<ChunkSummary>>
  readonly summary: string
  readonly failed: WriteFailure | null
}) => {
  const { view, seen, check } = input
  const fields = [SummaryField(h, input.summary, changeSummary), FailureNote(h, input.failed)]
  const close = ReviewActionsMessage.ClosedDialog()
  const shared = {
    key: "approve",
    open: input.open,
    eyebrow: "Approve",
    note: "Approval stays on this machine. Nothing goes to GitHub.",
    onClose: close
  }
  if (check.changed.length > 0) {
    const review = ReviewActionsMessage.PressedReviewChanges()
    return ConfirmDialog(h, {
      ...shared,
      title: `${plural(check.changed.length, "chunk", "chunks")} changed since you opened this (${nums(check.changed)})`,
      meta: shortSha(seen.head),
      body: [
        ChunkList(h, "Changed since you opened this", check.changed),
        h.p.class("ra-text").children(
          `Approve anyway approves ${shortSha(seen.head)}, the commit you opened. Anything newer shows as unreviewed.`
        ),
        ...fields
      ],
      actions: [
        Button(h, {
          tone: "secondary",
          label: "Approve anyway",
          onClick: ReviewActionsMessage.ConfirmedApprove({ approved: seen.head })
        }),
        SubmitButton(h, "Review the changes", review)
      ],
      onSubmit: review
    })
  }
  const approve = ReviewActionsMessage.ConfirmedApprove({ approved: view.head })
  return ConfirmDialog(h, {
    ...shared,
    title: `Approve with ${plural(check.unreviewed.length, "chunk", "chunks")} unreviewed?`,
    meta: shortSha(view.head),
    body: [ChunkList(h, "Unreviewed", check.unreviewed), ...fields],
    actions: [
      Button(h, { tone: "ghost", label: "Cancel", kbd: "Esc", onClick: close }),
      SubmitButton(h, "Approve", approve)
    ],
    onSubmit: approve
  })
}

export const ReviewActionsNoDeps = Html.component({
  name: "ReviewActions",
  model: Schema.Struct({
    seen: Schema.NullOr(Seen),
    open: Open,
    summary: Schema.String,
    failed: Schema.NullOr(WriteFailure)
  }),
  message: ReviewActionsMessage,
  queries: {
    change: {
      query: LiveChange,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? ReviewActionsMessage.SawChange({ seen: seenOf(result.value) }) : undefined
    }
  }
}).make({
  init: () => ({ seen: null, open: "none" as const, summary: "", failed: null }),
  update: ($, message) => {
    const view = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value : undefined
    const summary = summaryOf($.model.summary)
    return ReviewActionsMessage.match(message, {
      SawChange: ({ seen }) => $.model.seen === null ? $.evolve({ seen }) : $.model,
      PressedSend: () =>
        view === undefined || view.unsent === 0 ? $.model : $.evolve({ open: "send", failed: null }),
      PressedApprove: () => {
        if (view === undefined || $.model.seen === null) return $.model
        const { changed, unreviewed } = approveCheck(view.chunks, $.model.seen.chunks)
        if (changed.length > 0 || unreviewed.length > 0) return $.evolve({ open: "approve", failed: null })
        return $.evolve({ failed: null }).run(ApproveChange.make({ change: changeAt(view), approved: view.head, summary: null }))
      },
      ChangedSummary: ({ text }) => $.evolve({ summary: text }),
      ConfirmedSend: () =>
        view === undefined ? $.model : $.evolve({ failed: null }).run(SendComments.make({ change: changeAt(view), summary })),
      ConfirmedApprove: ({ approved }) =>
        view === undefined
          ? $.model
          : $.evolve({ failed: null }).run(ApproveChange.make({ change: changeAt(view), approved, summary })),
      PressedReviewChanges: () => {
        if (view === undefined || $.model.seen === null) return $.model
        const [first] = approveCheck(view.chunks, $.model.seen.chunks).changed
        const reviewed = $.evolve({ seen: seenOf(view), open: "none" })
        return first === undefined
          ? reviewed
          : reviewed.run(AppNavigation.Chunk.push({ params: { id: first.id } }).pipe(Command.asNoop))
      },
      ClosedDialog: () => $.evolve({ open: "none" }),
      SucceededWrite: () => $.evolve({ open: "none", summary: "" }),
      FailedWrite: ({ failure }) => $.evolve({ failed: failure })
    })
  },
  subscriptions: () => [
    HtmlSubscription.shortcuts([
      { key: "s", message: ReviewActionsMessage.PressedSend() },
      { key: "a", message: ReviewActionsMessage.PressedApprove() }
    ])
  ],
  view: (h, model) => {
    if (!AsyncResult.isSuccess(h.queries.change)) return h.div.class("ra")
    const view = h.queries.change.value
    const check = model.seen === null ? null : approveCheck(view.chunks, model.seen.chunks)
    const close = ReviewActionsMessage.ClosedDialog()
    const failure = FailureNote(h, model.failed)
    return h.div.class("ra").children(
      model.open === "none" && failure,
      view.unsent > 0 &&
        Button(h, { tone: "secondary", label: "Send comments", kbd: "S", onClick: ReviewActionsMessage.PressedSend() }),
      Button(h, { tone: "primary", label: "Approve", kbd: "A", onClick: ReviewActionsMessage.PressedApprove() }),
      ConfirmDialog(h, {
        key: "send",
        open: model.open === "send",
        eyebrow: "Send comments",
        title: `Send ${plural(view.unsent, "open comment", "open comments")}`,
        meta: shortSha(view.head),
        note: "No agent session: nothing leaves this machine.",
        body: [
          h.p.class("ra-text").children(
            "Your review becomes Reviewed with comments until the next commit. The comments stay open as the to-do list."
          ),
          SummaryField(h, model.summary, changeSummary),
          failure
        ],
        actions: [
          Button(h, { tone: "ghost", label: "Cancel", kbd: "Esc", onClick: close }),
          SubmitButton(h, "Send comments", ReviewActionsMessage.ConfirmedSend())
        ],
        onSubmit: ReviewActionsMessage.ConfirmedSend(),
        onClose: close
      }),
      check !== null && model.seen !== null &&
        ApproveDialog(h, {
          open: model.open === "approve",
          view,
          seen: model.seen,
          check,
          summary: model.summary,
          failed: model.failed
        })
    )
  }
})

export const ReviewActions = ReviewActionsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(LiveChange.layer, SendComments.layer, ApproveChange.layer).pipe(Layer.provide(ApiClient.layer))
  )
)
