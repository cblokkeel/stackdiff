import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { WriteApproval, WriteUnapproval } from "../../../src/api/Api"
import { Anchor, type CommentView, type LineRange, placeOf } from "../../../src/domain/comments"
import { ChunkId, ReplyId } from "../../../src/domain/ids"
import { ChangeAt, type Changed, type ChunkReview, type DiffSettings, nextToApprove, onlyWhitespaceChanged } from "../../../src/domain/review"
import { prOf } from "../../../src/domain/ship"
import { changeAt, type ChangeView, type ChunkSummary, neighbour, readOnly } from "../../../src/domain/view"
import { ChunkDiff } from "../../change/components/ChunkDiff"
import { FixDiff } from "../../change/components/FixDiff"
import { PrLink } from "../../change/components/PrLink"
import { RemovedChunkComments } from "../../change/components/RemovedChunkComments"
import { SendButton } from "../../change/components/SendButton"
import { LiveChange } from "../../change/queries/LiveChange"
import { ApiClient, settleWrite, WriteFailure } from "../../change/services/ApiClient"
import { RecordVisit } from "../../change/services/RecordVisit"
import { CodeText } from "../../components/CodeText"
import { EmptyState, NoChanges } from "../../components/EmptyState"
import { Button, ButtonLink } from "../../kit/Button"
import { fileCount, twoDigits } from "../../kit/ChunkRow"
import { AppNavigation, AppRoute } from "../../routes"
import "./ChunkPage.css"

const Showing = Schema.Literals(["interdiff", "full"])
type Showing = typeof Showing.Type

export const ChunkPageMessage = UiSchema.TaggedEnum({
  SawChange: { change: ChangeAt },
  PressedApprove: {},
  ChoseShowing: { showing: Showing },
  SucceededApprove: {},
  SucceededUnapprove: {},
  FailedApprove: { failure: WriteFailure }
})

const failed = (failure: WriteFailure) => ChunkPageMessage.FailedApprove({ failure })

export class ApproveChunk extends Command.Service<ApproveChunk>()("stackdiff/web/pages/chunk/ApproveChunk", {
  args: { write: WriteApproval },
  success: ChunkPageMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ write }) =>
      api.change.approve({ payload: write }).pipe(
        settleWrite<typeof ChunkPageMessage.Type>({ saved: ChunkPageMessage.SucceededApprove(), failed })
      )
  }))
}

export class UnapproveChunk extends Command.Service<UnapproveChunk>()("stackdiff/web/pages/chunk/UnapproveChunk", {
  args: { write: WriteUnapproval },
  success: ChunkPageMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ write }) =>
      api.change.unapprove({ payload: write }).pipe(
        settleWrite<typeof ChunkPageMessage.Type>({ saved: ChunkPageMessage.SucceededUnapprove(), failed })
      )
  }))
}

const failureNote = {
  ChangeMoved: "The branch changed before your approval was saved. Nothing was saved.",
  Unsaved: "Couldn't save your approval. Press A to try again."
} satisfies Record<WriteFailure, string>

const ReliesOn = <M>(h: Html.H<M>, view: ChangeView, chunk: ChunkSummary) => {
  const earlier = view.chunks.filter((candidate) => chunk.dependsOn.includes(candidate.id))
  return earlier.length > 0 &&
    h.p.class("chunk-relies").children(
      "Relies on ",
      earlier.flatMap((dependency, index) => [
        index > 0 && " · ",
        h.a.key(dependency.id).attr("href", AppRoute.Chunk.href({ params: { id: dependency.id } }))
          .children(`${twoDigits(dependency.num)} ${dependency.title}`)
      ])
    )
}

const ChunkPr = <M>(h: Html.H<M>, view: ChangeView, chunk: ChunkSummary) => {
  const pr = prOf(view.prs, chunk.id)
  return pr !== undefined && PrLink(h, pr, `PR #${pr.number}`)
}

const ChunkHeading = <M>(h: Html.H<M>, view: ChangeView, chunk: ChunkSummary) =>
  h.header.class("chunk-head").children(
    h.div.class("chunk-num").children(
      h.span.class("chunk-num-big").children(twoDigits(chunk.num)),
      h.span.class("chunk-num-of").children(`/${twoDigits(view.chunks.length)}`)
    ),
    h.div.class("chunk-titles").children(
      h.h1.class("chunk-title").children(chunk.title),
      chunk.summary !== null && h.p.class("chunk-summary").children(CodeText(h, chunk.summary)),
      ReliesOn(h, view, chunk),
      h.div.class("chunk-meta").children(
        h.span(fileCount(chunk.files.length)),
        h.span(
          h.span.class("chunk-add").children(`+${chunk.adds}`),
          " ",
          h.span.class("chunk-del").children(`−${chunk.dels}`)
        ),
        ChunkPr(h, view, chunk)
      )
    )
  )

const Missing = <M>(h: Html.H<M>, view: ChangeView) => {
  const first = view.chunks[0]
  if (first === undefined) return NoChanges(h, view)
  return EmptyState(h, {
    title: "This chunk no longer exists",
    children: [
      "Its file is no longer part of the change. ",
      h.a.attr("href", AppRoute.Chunk.href({ params: { id: first.id } })).children("Go to the first chunk")
    ]
  })
}

const chunkOf = (view: ChangeView, id: ChunkId) => view.chunks.find((chunk) => chunk.id === id)

const shortSha = (sha: string) => sha.slice(0, 7)

const toggled = { interdiff: "full", full: "interdiff" } as const satisfies Record<Showing, Showing>

const toggleLabel = { interdiff: "Show the full chunk", full: "Show only what changed" } satisfies Record<Showing, string>

const ChangedBanner = <M>(
  h: Html.H<M>,
  review: Changed,
  settings: DiffSettings,
  showing: Showing,
  choose: (showing: Showing) => M
) => {
  const onlyWhitespace = onlyWhitespaceChanged(review, settings)
  return h.div.class("chunk-changed").attr("role", "status").children(
    h.span.class("chunk-changed-dot").attr("aria-hidden", "true"),
    h.p.class("chunk-changed-text").children(
      h.strong(onlyWhitespace ? "Whitespace changed since you approved" : "Changed since you approved"),
      review.interdiff === null
        ? [" · the commit you approved, ", h.code(shortSha(review.since)), ", is gone, so this is the full chunk"]
        : onlyWhitespace
        ? " · it can matter in this chunk's files"
        : [
          " · ",
          h.span.class("chunk-add").children(`+${review.interdiff.adds}`),
          " ",
          h.span.class("chunk-del").children(`−${review.interdiff.dels}`)
        ]
    ),
    review.interdiff !== null &&
      Button(h, { tone: "secondary", label: toggleLabel[showing], onClick: choose(toggled[showing]) })
  )
}

const shownDiff = (review: ChunkReview, settings: DiffSettings, showing: Showing) =>
  review._tag === "Changed" && review.interdiff !== null && showing === "interdiff"
    ? { since: review.since, whitespace: onlyWhitespaceChanged(review, settings) ? "show" as const : settings.whitespace }
    : { since: null, whitespace: settings.whitespace }

const nextLabel = (next: ChunkSummary) => `${next.review._tag === "Changed" ? "Next changed" : "Next"}: ${next.title}`

const Actions = <M>(h: Html.H<M>, view: ChangeView, chunk: ChunkSummary, onApprove: M) => {
  const next = neighbour(view.chunks, chunk.id, 1)
  const approved = chunk.review._tag === "Approved"
  const locked = readOnly(view)
  return h.div.class("chunk-actions").children(
    Button(h, {
      tone: approved ? "secondary" : "primary",
      label: approved ? "Unapprove" : "Approve",
      kbd: "A",
      onClick: onApprove,
      ...(locked === null ? {} : { disabled: locked })
    }),
    next !== undefined &&
      ButtonLink(h, {
        tone: "secondary",
        label: nextLabel(next),
        kbd: "J",
        href: AppRoute.Chunk.href({ params: { id: next.id } })
      }),
    SendButton(h, { key: "send-chunk", props: { chunk: chunk.id } })
  )
}

const linesWord = (range: LineRange) => {
  const lines = range.start === range.end ? `line ${range.start}` : `lines ${range.start}–${range.end}`
  return range.side === "old" ? `old ${lines}` : lines
}

const rangeOf = (comment: CommentView) => placeOf(comment.state)?.range ?? comment.range

const WholeFix = <M>(h: Html.H<M>, view: ChangeView, chunk: ChunkSummary, reply: ReplyId) => {
  const comment = view.comments.find((candidate) => candidate.replies.some((written) => written.id === reply))
  return h.article.class("chunk").children(
    h.div.class("fix-bar").attr("role", "status").children(
      h.p.class("fix-bar-text").children(
        comment === undefined ? "This fix is no longer in the review" : `Fix for your comment on ${linesWord(rangeOf(comment))}`
      ),
      h.span.class("fix-bar-dot").attr("aria-hidden", "true").children("·"),
      h.a.class("fix-bar-back").attr("href", AppRoute.Chunk.href({ params: { id: chunk.id } })).children("Back to chunk")
    ),
    comment !== undefined && FixDiff(h, { key: `whole ${reply}`, props: { reply, only: null, layout: view.settings.layout } })
  )
}

export const ChunkPageNoDeps = Html.component({
  name: "ChunkPage",
  props: Schema.Struct({ id: ChunkId, shown: Schema.NullOr(Anchor), fix: Schema.NullOr(ReplyId) }),
  model: Schema.Struct({ failed: Schema.NullOr(WriteFailure), showing: Showing, visited: Schema.Boolean }),
  message: ChunkPageMessage,
  queries: {
    change: {
      query: LiveChange,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? ChunkPageMessage.SawChange({ change: changeAt(result.value) }) : undefined
    }
  }
}).make({
  init: () => ({ failed: null, showing: "interdiff" as const, visited: false }),
  update: {
    SawChange: ($, { change }) =>
      $.model.visited
        ? $.model
        : $.evolve({ visited: true }).run(RecordVisit.make({ write: { change, page: { _tag: "Chunk", id: $.props.id } } })),
    PressedApprove: ($) => {
      const view = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value : undefined
      const chunk = view === undefined ? undefined : chunkOf(view, $.props.id)
      if (view === undefined || chunk === undefined || readOnly(view) !== null) return $.model
      const cleared = $.evolve({ failed: null })
      const change = changeAt(view)
      return chunk.review._tag === "Approved"
        ? cleared.run(UnapproveChunk.make({ write: { change, chunk: chunk.id } }))
        : cleared.run(ApproveChunk.make({ write: { change, chunk: chunk.id, hash: chunk.hash } }))
    },
    SucceededApprove: ($) => {
      const chunks = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value.chunks : []
      const next = nextToApprove(chunks, $.props.id)
      if (next === undefined) return $.model
      return $.run(AppNavigation.Chunk.push({ params: { id: next } }).pipe(Command.asNoop))
    },
    ChoseShowing: ($, { showing }) => $.evolve({ showing }),
    SucceededUnapprove: ($) => $.model,
    FailedApprove: ($, { failure }) => $.evolve({ failed: failure })
  },
  subscriptions: () => [HtmlSubscription.shortcuts([{ key: "a", message: ChunkPageMessage.PressedApprove() }])],
  head: ({ props, queries }) => [
    Head.title(
      AsyncResult.isSuccess(queries.change)
        ? chunkOf(queries.change.value, props.id)?.title ?? "Missing chunk"
        : "Loading…"
    )
  ],
  view: (h, model) =>
    AsyncResult.match(h.queries.change, {
      onInitial: () => h.p.class("page-note").children("Loading the change…"),
      onFailure: () => h.p.class("page-note").attr("role", "alert").children("Lost the connection to stackdiff."),
      onSuccess: ({ value: view }) => {
        const chunk = chunkOf(view, h.props.id)
        if (chunk === undefined) return Missing(h, view)
        if (h.props.fix !== null) return WholeFix(h, view, chunk, h.props.fix)
        return h.article.class("chunk").children(
          ChunkHeading(h, view, chunk),
          chunk.review._tag === "Changed" &&
            ChangedBanner(h, chunk.review, view.settings, model.showing, (showing) => ChunkPageMessage.ChoseShowing({ showing })),
          ChunkDiff(h, {
            key: chunk.id,
            props: {
              chunk: chunk.id,
              hash: chunk.hash,
              head: view.head,
              shown: h.props.shown,
              ...view.settings,
              ...shownDiff(chunk.review, view.settings, model.showing)
            }
          }),
          view.overview === null && chunk.num === 1 && RemovedChunkComments(h, view),
          Actions(h, view, chunk, ChunkPageMessage.PressedApprove()),
          model.failed !== null && h.p.class("chunk-error").attr("role", "alert").children(failureNote[model.failed])
        )
      }
    })
})

export const ChunkPage = ChunkPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(LiveChange.layer, ApproveChunk.layer, UnapproveChunk.layer, RecordVisit.layer).pipe(
      Layer.provide(ApiClient.layer)
    )
  )
)
