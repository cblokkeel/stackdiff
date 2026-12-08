import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Mount, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { ChunkId } from "../../../src/domain/ids"
import { type CommentView, openCommentsIn } from "../../../src/domain/comments"
import { type ChangeView, type ChunkSummary, neighbour } from "../../../src/domain/view"
import { ChunkRow, type ChunkRowState, fileCount } from "../../kit/ChunkRow"
import { Kbd } from "../../kit/Kbd"
import { AppNavigation, AppRoute } from "../../routes"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient } from "../services/ApiClient"
import "./Rail.css"

const RailMessage = UiSchema.TaggedEnum({
  PressedNext: {},
  PressedPrevious: {}
})

export const ScrollIntoView = Mount.make("ScrollIntoView", {}, (node: HTMLElement) =>
  Effect.sync(() => {
    node.scrollIntoView({ block: "nearest" })
    return Component.noop
  }))

export const chunkRowState = (chunk: ChunkSummary, current: ChunkId | null): ChunkRowState => {
  if (chunk.id === current) return "current"
  return chunk.review._tag === "Reviewed" ? "reviewed" : "unreviewed"
}

const rowMeta = (chunk: ChunkSummary) => {
  if (chunk.review._tag !== "Changed") return fileCount(chunk.files.length)
  const { interdiff } = chunk.review
  return interdiff === null ? "changed since review" : `+${interdiff.adds} −${interdiff.dels} since review`
}

const commentNote = (open: number) => {
  if (open === 0) return undefined
  return open === 1 ? "1 comment" : `${open} comments`
}

const Row = <M>(h: Html.H<M>, chunk: ChunkSummary, comments: ReadonlyArray<CommentView>, current: ChunkId | null) => {
  const isCurrent = chunk.id === current
  const link = h.a.key(chunk.id).class("rail-link")
    .attr("href", AppRoute.Chunk.href({ params: { id: chunk.id } }))
    .attr("aria-current", isCurrent ? "page" : "false")
  return (isCurrent ? link.onMount(ScrollIntoView()) : link)
    .children(
      ChunkRow(h, {
        state: chunkRowState(chunk, current),
        num: chunk.num,
        title: chunk.title,
        meta: rowMeta(chunk),
        note: commentNote(openCommentsIn(comments, chunk.id)),
        adds: chunk.adds,
        dels: chunk.dels
      })
    )
}

const Footer = <M>(h: Html.H<M>, view: ChangeView) =>
  h.footer.class("rail-footer").children(
    h.span(
      h.span.class("rail-add").children(`+${view.totals.adds}`),
      " ",
      h.span.class("rail-del").children(`−${view.totals.dels}`),
      ` · ${fileCount(view.totals.files)}`
    ),
    h.span.class("rail-keys").children(Kbd(h, "J"), Kbd(h, "K"), " move")
  )

const Rows = <M>(h: Html.H<M>, view: ChangeView, current: ChunkId | null) => [
  h.div.class("rail-rows").children(view.chunks.map((chunk) => Row(h, chunk, view.comments, current))),
  Footer(h, view)
]

export const RailNoDeps = Html.component({
  name: "Rail",
  props: Schema.Struct({ current: Schema.NullOr(ChunkId) }),
  model: Schema.Null,
  message: RailMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: () => null,
  update: ($, message) => {
    const chunks = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value.chunks : []
    const target = neighbour(chunks, $.props.current, message._tag === "PressedNext" ? 1 : -1)
    if (target === undefined) return $.model
    return $.run(AppNavigation.Chunk.push({ params: { id: target.id } }).pipe(Command.asNoop))
  },
  subscriptions: () => [
    HtmlSubscription.shortcuts([
      { key: "j", message: RailMessage.PressedNext() },
      { key: "k", message: RailMessage.PressedPrevious() }
    ])
  ],
  view: (h) =>
    h.nav.class("rail").attr("aria-label", "Chunks").children(
      h.div.class("rail-label").children("Chunks"),
      AsyncResult.isSuccess(h.queries.change) && Rows(h, h.queries.change.value, h.props.current)
    )
})

export const Rail = RailNoDeps.pipe(Component.provide(LiveChange.layer.pipe(Layer.provide(ApiClient.layer))))
