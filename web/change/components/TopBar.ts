import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component } from "effect/ui"
import { Html } from "effect/ui/html"
import { ChunkId } from "../../../src/domain/ids"
import type { ChangeView } from "../../../src/domain/view"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient } from "../services/ApiClient"
import { plural } from "../../kit/ChunkRow"
import { Tag } from "../../kit/Tag"
import { AgentSession } from "./AgentSession"
import { DiffSettingsMenu } from "./DiffSettingsMenu"
import { PullRequests } from "./PullRequests"
import { chunkRowState } from "./Rail"
import { ReviewActions } from "./ReviewActions"
import "./TopBar.css"

const shortSha = (sha: string) => sha.slice(0, 7)

const Position = <M>(h: Html.H<M>, view: ChangeView) =>
  h.span.class("top-position").children(
    h.span.class("top-branch").children(view.branch ?? "detached HEAD"),
    h.span.class("top-base").children(`vs ${view.base.ref}`),
    h.span.class("top-sha").children(shortSha(view.head))
  )

const ReviewState = <M>(h: Html.H<M>, view: ChangeView) => {
  const { review } = view
  switch (review._tag) {
    case "Unreviewed":
      return Tag(h, { tone: "neutral", label: "Unreviewed" })
    case "ReviewedWithComments":
      return Tag(h, { tone: "accent", label: "Reviewed with comments" })
    case "Approved":
      return Tag(h, {
        tone: "add",
        label: review.openComments === 0
          ? `Approved ${shortSha(review.head)}`
          : `Approved ${shortSha(review.head)} · ${plural(review.openComments, "open comment", "open comments")}`
      })
  }
}

const Progress = <M>(h: Html.H<M>, view: ChangeView, current: ChunkId | null) =>
  h.span.class("top-progress").children(
    `${view.progress.reviewed}/${view.progress.total} reviewed`,
    h.span.class("top-segments").attr("aria-hidden", "true").children(
      view.chunks.map((chunk) =>
        h.span.key(chunk.id).class("top-segment").attr("data-state", chunkRowState(chunk, current))
      )
    )
  )

export const TopBarNoDeps = Html.component({
  name: "TopBar",
  props: Schema.Struct({ current: Schema.NullOr(ChunkId) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: () => null,
  update: {},
  view: (h) =>
    h.header.class("top").children(
      h.span.class("top-wordmark").children("stackdiff"),
      h.span.class("top-divider"),
      AsyncResult.isSuccess(h.queries.change) && [
        Position(h, h.queries.change.value),
        ReviewState(h, h.queries.change.value)
      ],
      PullRequests(h, { key: "pull-requests" }),
      h.span.class("top-space"),
      h.queries.change.waiting &&
        h.span.class("top-status").attr("role", "status").children("Reconnecting…"),
      AgentSession(h, { key: "agent-session" }),
      DiffSettingsMenu(h, { key: "diff-settings" }),
      AsyncResult.isSuccess(h.queries.change) && h.queries.change.value.chunks.length > 0 && [
        h.span.class("top-divider"),
        Progress(h, h.queries.change.value, h.props.current),
        h.span.class("top-divider")
      ],
      ReviewActions(h, { key: "review-actions" })
    )
})

export const TopBar = TopBarNoDeps.pipe(Component.provide(LiveChange.layer.pipe(Layer.provide(ApiClient.layer))))
