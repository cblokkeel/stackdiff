import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Mount, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { ChunkId, FilePath, type PrNumber } from "../../../src/domain/ids"
import { askedIn, type CommentView, openCommentsIn } from "../../../src/domain/comments"
import { type DiffSettings, firstToApprove, onlyWhitespaceChanged } from "../../../src/domain/review"
import { prOf, type PrView, rebuiltBy, waitingPr } from "../../../src/domain/ship"
import { type ChangeView, type Chunker, type ChunkSummary, neighbour } from "../../../src/domain/view"
import { ChunkMeta, ChunkRow, type ChunkRowState, fileCount } from "../../kit/ChunkRow"
import { Kbd } from "../../kit/Kbd"
import { OverviewRow } from "../../kit/OverviewRow"
import { AppNavigation, AppRoute } from "../../routes"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient } from "../services/ApiClient"
import { FileFocus, FileFocusMessage, type FileFocusState } from "./FileFocus"
import { FilesFolded } from "./FilesFolded"
import { PushPreview } from "./PushPreview"
import "./Rail.css"

export const RailAt = Schema.Union([
  Schema.TaggedStruct("Overview", {}),
  Schema.TaggedStruct("Chunk", { id: ChunkId }),
  Schema.TaggedStruct("Elsewhere", {})
])
export type RailAt = typeof RailAt.Type

const currentChunk = (at: RailAt) => at._tag === "Chunk" ? at.id : null

const RailMessage = UiSchema.TaggedEnum({
  PressedNext: {},
  PressedPrevious: {},
  PressedFile: { path: FilePath },
  ToggledFiles: {}
})

type RailH = Html.H<typeof RailMessage.Type>

export const ScrollIntoView = Mount.make("ScrollIntoView", {}, (node: HTMLElement) =>
  Effect.sync(() => {
    node.scrollIntoView({ block: "nearest" })
    return Component.noop
  }))

export const chunkRowState = (chunk: ChunkSummary, current: ChunkId | null): ChunkRowState => {
  if (chunk.id === current) return "current"
  return chunk.review._tag === "Approved" ? "approved" : "unreviewed"
}

const changedTag = (chunk: ChunkSummary, settings: DiffSettings) => {
  const { review } = chunk
  if (review._tag !== "Changed") return undefined
  if (review.interdiff === null) return "changed"
  if (onlyWhitespaceChanged(review, settings)) return "whitespace changed"
  return `changed +${review.interdiff.adds} −${review.interdiff.dels}`
}

const commentNote = (comments: ReadonlyArray<CommentView>, chunk: ChunkId) => {
  if (askedIn(comments, chunk)) return "agent asked"
  const open = openCommentsIn(comments, chunk)
  if (open === 0) return undefined
  return open === 1 ? "1 comment" : `${open} comments`
}

const prNote = (prs: ReadonlyArray<PrView>, chunk: ChunkId) => {
  const pr = prOf(prs, chunk)
  if (pr === undefined) return undefined
  switch (pr.status?._tag) {
    case "Merged":
      return `merged in #${pr.number}`
    case "Closed":
      return `closed in #${pr.number}`
    default:
      return `in #${pr.number}`
  }
}

const rowNote = (view: ChangeView, chunk: ChunkId) => {
  const notes = [prNote(view.prs, chunk), commentNote(view.comments, chunk)].filter((note) => note !== undefined)
  return notes.length === 0 ? undefined : notes.join(" · ")
}

const previewed = (prs: ReadonlyArray<PrView>, hovered: PrNumber | null) => {
  const waiting = waitingPr(prs)
  return waiting === undefined || waiting.number !== hovered ? [] : rebuiltBy(prs, waiting.number).map((pr) => pr.chunk)
}

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1)

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)

const Files = (h: RailH, chunk: ChunkSummary, reading: FilePath | null) =>
  h.ul.class("rail-files").attr("aria-label", `Files in chunk ${chunk.num}`).children(
    chunk.files.map((file) =>
      h.li.key(file.path).children(
        h.button.class("rail-file").attr("type", "button").attr("title", file.path)
          .attr("aria-current", file.path === reading ? "true" : "false")
          .on("click", RailMessage.PressedFile({ path: file.path }))
          .children(
            h.span.class("rail-file-path").children(
              h.span.class("rail-file-folder").children(folderOf(file.path)),
              h.span.class("rail-file-name").children(nameOf(file.path))
            ),
            h.span.class("rail-add").children(`+${file.adds}`),
            h.span.class("rail-del").children(`−${file.dels}`)
          )
      )
    )
  )

const FilesToggle = (h: RailH, count: number, folded: boolean) =>
  h.button.class("rail-files-toggle").attr("type", "button")
    .attr("aria-expanded", folded ? "false" : "true")
    .on("click", RailMessage.ToggledFiles())
    .children(`${fileCount(count)} ${folded ? "›" : "⌄"}`)

interface RowContext {
  readonly current: ChunkId | null
  readonly pushing: ReadonlyArray<ChunkId>
  readonly reading: FilePath | null
  readonly folded: boolean
}

const Row = (h: RailH, chunk: ChunkSummary, view: ChangeView, { current, pushing, reading, folded }: RowContext) => {
  const isCurrent = chunk.id === current
  const link = h.a.class("rail-link")
    .attr("href", AppRoute.Chunk.href({ params: { id: chunk.id } }))
    .attr("aria-current", isCurrent ? "page" : "false")
    .attr("data-merged", String(prOf(view.prs, chunk.id)?.status?._tag === "Merged"))
    .attr("data-pushing", String(pushing.includes(chunk.id)))
  const changed = changedTag(chunk, view.settings)
  const note = rowNote(view, chunk.id)
  const row = (isCurrent ? link.onMount(ScrollIntoView()) : link)
    .children(
      ChunkRow(h, {
        state: chunkRowState(chunk, current),
        num: chunk.num,
        title: chunk.title,
        meta: isCurrent
          ? null
          : ChunkMeta(h, {
            files: changed === undefined && h.span.class("cr-file").children(fileCount(chunk.files.length)),
            changed,
            note
          }),
        adds: chunk.adds,
        dels: chunk.dels
      })
    )
  return h.div.key(chunk.id).class("rail-item").children(
    row,
    isCurrent && h.div.class("rail-current-meta").children(
      ChunkMeta(h, { files: FilesToggle(h, chunk.files.length, folded), changed, note })
    ),
    isCurrent && !folded && Files(h, chunk, reading)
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

const Overview = <M>(h: Html.H<M>, at: RailAt) => {
  const isCurrent = at._tag === "Overview"
  const link = h.a.key("overview").class("rail-link")
    .attr("href", AppRoute.Overview.href())
    .attr("aria-current", isCurrent ? "page" : "false")
  return h.div.class("rail-overview").children(
    (isCurrent ? link.onMount(ScrollIntoView()) : link).children(
      OverviewRow(h, { state: isCurrent ? "current" : "default", title: "Overview", meta: "How the chunks connect" })
    )
  )
}

const chunkedBy = (chunker: Chunker) => chunker._tag === "Plan" ? `chunked by ${chunker.agent}` : "one per file"

interface Shared {
  readonly hovered: PrNumber | null
  readonly focus: FileFocusState
  readonly folded: boolean
}

const Rows = (h: RailH, view: ChangeView, at: RailAt, { hovered, focus, folded }: Shared) => {
  const current = currentChunk(at)
  const reading = focus.reading?.chunk === current ? focus.reading.path : null
  const context = { current, pushing: previewed(view.prs, hovered), reading, folded }
  return [
    view.overview !== null && Overview(h, at),
    h.div.class("rail-label").children(h.span("Chunks"), h.span.class("rail-chunker").children(chunkedBy(view.chunker))),
    h.div.class("rail-rows").children(view.chunks.map((chunk) => Row(h, chunk, view, context))),
    Footer(h, view)
  ]
}

export const RailNoDeps = Html.component({
  name: "Rail",
  props: Schema.Struct({ at: RailAt }),
  model: Schema.Null,
  message: RailMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } },
  reads: { hovered: PushPreview, focus: FileFocus, folded: FilesFolded }
}).make({
  init: () => null,
  update: ($, message) => {
    const chunks = AsyncResult.isSuccess($.queries.change) ? $.queries.change.value.chunks : []
    const current = currentChunk($.props.at)
    const step = (direction: 1 | -1) => {
      const target = current === null && direction === 1 ? firstToApprove(chunks) : neighbour(chunks, current, direction)?.id
      if (target === undefined) return $.model
      return $.run(AppNavigation.Chunk.push({ params: { id: target } }).pipe(Command.asNoop))
    }
    return RailMessage.match(message, {
      PressedNext: () => step(1),
      PressedPrevious: () => step(-1),
      PressedFile: ({ path }) =>
        current === null ? $.model : $.send(FileFocus, FileFocusMessage.Picked({ file: { chunk: current, path } })),
      ToggledFiles: () => $.run(FilesFolded.set(!$.reads.folded))
    })
  },
  subscriptions: () => [
    HtmlSubscription.shortcuts([
      { key: "j", message: RailMessage.PressedNext() },
      { key: "k", message: RailMessage.PressedPrevious() }
    ])
  ],
  view: (h) =>
    h.nav.class("rail").attr("aria-label", "Chunks").children(
      AsyncResult.isSuccess(h.queries.change)
        ? Rows(h, h.queries.change.value, h.props.at, h.reads)
        : h.div.class("rail-label").children(h.span("Chunks"))
    )
})

export const Rail = RailNoDeps.pipe(Component.provide(LiveChange.layer.pipe(Layer.provide(ApiClient.layer))))
