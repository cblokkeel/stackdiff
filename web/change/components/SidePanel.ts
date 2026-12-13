import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { type CommentView, type LineRange, Place, placeOf } from "../../../src/domain/comments"
import { CommentId, type FilePath } from "../../../src/domain/ids"
import { Page } from "../../../src/domain/review"
import {
  type ChangeView,
  openThreads,
  removedHome,
  type ThreadGroup,
  threadGroups,
  threadLabel
} from "../../../src/domain/view"
import { twoDigits } from "../../kit/ChunkRow"
import { Switch } from "../../kit/Switch"
import { Tabs } from "../../kit/Tabs"
import { AppRoute, linesHref } from "../../routes"
import { threadChunkFiles } from "../queries/ChunkFiles"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient } from "../services/ApiClient"
import { ChatPanel } from "./ChatPanel"
import { JumpTo, JumpToMessage } from "./JumpTo"
import { PrefetchChunks } from "./PrefetchChunks"
import { ResolvedShown } from "./ResolvedShown"
import "./SidePanel.css"

const Tab = Schema.Literals(["chat", "threads"])
type Tab = typeof Tab.Type

export const SidePanelMessage = UiSchema.TaggedEnum({
  ChoseTab: { tab: Tab },
  ToggledResolved: {},
  PickedThread: { thread: CommentId, place: Schema.NullOr(Place) }
})

const fileName = (path: FilePath) => path.slice(path.lastIndexOf("/") + 1)

const lineSpan = ({ start, end, side }: LineRange) =>
  `${start === end ? start : `${start}–${end}`}${side === "old" ? " (old)" : ""}`

type PickThread<M> = (thread: CommentId, place: Place | null) => M

const pageHref = (page: Page | undefined) => {
  if (page === undefined) return undefined
  return page._tag === "Overview" ? AppRoute.Overview.href() : AppRoute.Chunk.href({ params: { id: page.id } })
}

interface RowTarget<M> {
  readonly home: string | undefined
  readonly pick: PickThread<M>
}

const RowLink = <M>(h: Html.H<M>, comment: CommentView, group: ThreadGroup, target: RowTarget<M>) => {
  if (target.home === undefined) return h.div
  const place = group.chunk === null ? null : placeOf(comment.state)
  return h.a.attr("href", place === null ? target.home : linesHref(place.chunk, place)).on("click", target.pick(comment.id, place))
}

const ThreadRow = <M>(h: Html.H<M>, comment: CommentView, group: ThreadGroup, target: RowTarget<M>) => {
  const label = threadLabel(comment)
  const place = placeOf(comment.state)
  const at = place ?? comment
  return h.li.key(comment.id).children(
    RowLink(h, comment, group, target).class("thread-row").attr("data-state", label).children(
      h.span.class("thread-row-mark").attr("aria-hidden", "true").children(label === "resolved" ? "✓" : "●"),
      h.span.class("thread-row-at").children(`${fileName(at.path)}:${lineSpan(at.range)}`),
      h.span.class("thread-row-state").children(label),
      h.span.class("thread-row-body").children(`“${comment.body.split("\n")[0]}”`),
      place === null && label !== "outdated" && h.span.class("thread-row-changed").children("code changed")
    )
  )
}

const Group = <M>(h: Html.H<M>, group: ThreadGroup, showResolved: boolean, current: Page, target: RowTarget<M>) => {
  const rows = showResolved ? [...group.open, ...group.resolved] : group.open
  const isCurrent = group.chunk !== null && current._tag === "Chunk" && current.id === group.chunk.id
  return rows.length > 0 &&
    h.section.key(group.chunk?.id ?? "removed").class("threads-group").attr("data-current", `${isCurrent}`).children(
      h.h3.class("threads-chunk").children(
        group.chunk === null
          ? "Removed chunks"
          : [h.span.class("threads-num").children(twoDigits(group.chunk.num)), h.span.class("threads-title").children(group.chunk.title)]
      ),
      h.ul.class("threads-rows").children(rows.map((comment) => ThreadRow(h, comment, group, target)))
    )
}

const Threads = <M>(h: Html.H<M>, view: ChangeView, current: Page, options: {
  readonly showResolved: boolean
  readonly toggle: M
  readonly pick: PickThread<M>
}) => {
  const groups = threadGroups(view)
  const resolved = groups.reduce((sum, group) => sum + group.resolved.length, 0)
  return h.div.class("threads").children(
    resolved > 0 &&
      h.div.class("threads-resolved").children(
        h.span.class("threads-resolved-label").children(`Show resolved · ${resolved}`),
        Switch(h, { label: "Show resolved", on: options.showResolved, onClick: options.toggle })
      ),
    groups.length === 0 &&
      h.p.class("threads-empty").children("No threads yet. Select lines in the diff to comment on them."),
    groups.map((group) =>
      Group(h, group, options.showResolved, current, {
        home: pageHref(group.chunk === null ? removedHome(view) : { _tag: "Chunk", id: group.chunk.id }),
        pick: options.pick
      })
    )
  )
}

const pageKey = (page: Page) => page._tag === "Chunk" ? page.id : "overview"

export const SidePanelNoDeps = Html.component({
  name: "SidePanel",
  props: Schema.Struct({ page: Page }),
  model: Schema.Struct({ tab: Tab }),
  message: SidePanelMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } },
  reads: { showResolved: ResolvedShown }
}).make({
  init: () => ({ tab: "chat" as const }),
  update: {
    ChoseTab: ($, { tab }) => $.evolve({ tab }),
    ToggledResolved: ($) => $.run(ResolvedShown.set(!$.reads.showResolved)),
    PickedThread: ($, { thread, place }) => $.send(JumpTo, JumpToMessage.PickedThread({ thread, place }))
  },
  view: (h, model) => {
    const view = AsyncResult.isSuccess(h.queries.change) ? h.queries.change.value : undefined
    const { page } = h.props
    return h.aside.class("side").children(
      h.header.class("side-head").children(
        Tabs(h, {
          label: "Side panel",
          tabs: [
            { label: "Chat", selected: model.tab === "chat", onClick: SidePanelMessage.ChoseTab({ tab: "chat" }) },
            {
              label: "Threads",
              count: view === undefined ? undefined : openThreads(view),
              selected: model.tab === "threads",
              onClick: SidePanelMessage.ChoseTab({ tab: "threads" })
            }
          ]
        })
      ),
      h.div.class("side-body").attr("role", "tabpanel").attr("hidden", model.tab === "chat" ? undefined : "").children(
        ChatPanel(h, { key: `chat ${pageKey(page)}`, props: { page } })
      ),
      model.tab === "threads" && view !== undefined &&
        h.div.class("side-body").attr("role", "tabpanel").children(
          PrefetchChunks(h, {
            key: `prefetch ${view.head}`,
            props: { chunks: threadChunkFiles(view, page._tag === "Chunk" ? page.id : null) }
          }),
          Threads(h, view, page, {
            showResolved: h.reads.showResolved,
            toggle: SidePanelMessage.ToggledResolved(),
            pick: (thread, place) => SidePanelMessage.PickedThread({ thread, place })
          })
        )
    )
  }
})

export const SidePanel = SidePanelNoDeps.pipe(
  Component.provide(LiveChange.layer.pipe(Layer.provide(ApiClient.layer)))
)
