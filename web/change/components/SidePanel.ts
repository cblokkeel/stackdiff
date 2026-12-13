import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { type CommentView, type LineRange, Place, placeOf } from "../../../src/domain/comments"
import type { FilePath } from "../../../src/domain/ids"
import { Page } from "../../../src/domain/review"
import {
  type ChangeView,
  type ChunkSummary,
  openThreads,
  type ThreadGroup,
  threadGroups,
  threadLabel
} from "../../../src/domain/view"
import { twoDigits } from "../../kit/ChunkRow"
import { Tabs } from "../../kit/Tabs"
import { AppRoute, linesHref } from "../../routes"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient } from "../services/ApiClient"
import { ChatPanel } from "./ChatPanel"
import { JumpToLines, JumpToLinesMessage } from "./JumpToLines"
import "./SidePanel.css"

const Tab = Schema.Literals(["chat", "threads"])
type Tab = typeof Tab.Type

export const SidePanelMessage = UiSchema.TaggedEnum({
  ChoseTab: { tab: Tab },
  ToggledResolved: {},
  PickedThread: { place: Place }
})

const fileName = (path: FilePath) => path.slice(path.lastIndexOf("/") + 1)

const lineSpan = ({ start, end, side }: LineRange) =>
  `${start === end ? start : `${start}–${end}`}${side === "old" ? " (old)" : ""}`

type PickLines<M> = (place: Place) => M

const RowLink = <M>(h: Html.H<M>, place: Place | null, chunk: ChunkSummary | null, pick: PickLines<M>) => {
  if (chunk === null) return h.div
  if (place === null) return h.a.attr("href", AppRoute.Chunk.href({ params: { id: chunk.id } }))
  return h.a.attr("href", linesHref(chunk.id, place)).on("click", pick(place))
}

const ThreadRow = <M>(h: Html.H<M>, comment: CommentView, group: ThreadGroup, pick: PickLines<M>) => {
  const label = threadLabel(comment)
  const place = placeOf(comment.state)
  const at = place ?? comment
  return h.li.key(comment.id).children(
    RowLink(h, place, group.chunk, pick).class("thread-row").attr("data-state", label).children(
      h.span.class("thread-row-mark").attr("aria-hidden", "true").children(label === "resolved" ? "✓" : "●"),
      h.span.class("thread-row-at").children(`${fileName(at.path)}:${lineSpan(at.range)}`),
      h.span.class("thread-row-state").children(label),
      h.span.class("thread-row-body").children(`“${comment.body.split("\n")[0]}”`)
    )
  )
}

const Group = <M>(h: Html.H<M>, group: ThreadGroup, showResolved: boolean, current: Page, pick: PickLines<M>) => {
  const rows = showResolved ? [...group.open, ...group.resolved] : group.open
  const isCurrent = group.chunk !== null && current._tag === "Chunk" && current.id === group.chunk.id
  return rows.length > 0 &&
    h.section.key(group.chunk?.id ?? "removed").class("threads-group").attr("data-current", `${isCurrent}`).children(
      h.h3.class("threads-chunk").children(
        group.chunk === null
          ? "Removed chunks"
          : [h.span.class("threads-num").children(twoDigits(group.chunk.num)), h.span.class("threads-title").children(group.chunk.title)]
      ),
      h.ul.class("threads-rows").children(rows.map((comment) => ThreadRow(h, comment, group, pick)))
    )
}

const Threads = <M>(h: Html.H<M>, view: ChangeView, current: Page, options: {
  readonly showResolved: boolean
  readonly toggle: M
  readonly pick: PickLines<M>
}) => {
  const groups = threadGroups(view)
  const resolved = groups.reduce((sum, group) => sum + group.resolved.length, 0)
  return h.div.class("threads").children(
    resolved > 0 &&
      h.button.class("threads-toggle").attr("type", "button").attr("aria-expanded", `${options.showResolved}`)
        .on("click", options.toggle)
        .children(`${resolved} resolved`),
    groups.length === 0 &&
      h.p.class("threads-empty").children("No threads yet. Select lines in the diff to comment on them."),
    groups.map((group) => Group(h, group, options.showResolved, current, options.pick))
  )
}

const pageKey = (page: Page) => page._tag === "Chunk" ? page.id : "overview"

export const SidePanelNoDeps = Html.component({
  name: "SidePanel",
  props: Schema.Struct({ page: Page }),
  model: Schema.Struct({ tab: Tab, showResolved: Schema.Boolean }),
  message: SidePanelMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: () => ({ tab: "chat" as const, showResolved: false }),
  update: {
    ChoseTab: ($, { tab }) => $.evolve({ tab }),
    ToggledResolved: ($) => $.evolve({ showResolved: !$.model.showResolved }),
    PickedThread: ($, { place }) => $.send(JumpToLines, JumpToLinesMessage.Picked({ place }))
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
          Threads(h, view, page, {
            showResolved: model.showResolved,
            toggle: SidePanelMessage.ToggledResolved(),
            pick: (place) => SidePanelMessage.PickedThread({ place })
          })
        )
    )
  }
})

export const SidePanel = SidePanelNoDeps.pipe(
  Component.provide(LiveChange.layer.pipe(Layer.provide(ApiClient.layer)))
)
