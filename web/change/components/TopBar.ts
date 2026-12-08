import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component } from "effect/ui"
import { Html } from "effect/ui/html"
import type { ChangeView } from "../../../src/domain/view"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient } from "../services/ApiClient"
import "./TopBar.css"

const shortSha = (sha: string) => sha.slice(0, 7)

const Position = <M>(h: Html.H<M>, view: ChangeView) =>
  h.span.class("top-position").children(
    h.span.class("top-branch").children(view.branch ?? "detached HEAD"),
    h.span.class("top-base").children(`vs ${view.base.ref}`),
    h.span.class("top-sha").children(shortSha(view.head))
  )

const TopBarNoDeps = Html.component({
  name: "TopBar",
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
      AsyncResult.isSuccess(h.queries.change) && Position(h, h.queries.change.value),
      h.span.class("top-space"),
      h.queries.change.waiting &&
        h.span.class("top-status").attr("role", "status").children("Reconnecting…")
    )
})

export const TopBar = TopBarNoDeps.pipe(Component.provide(LiveChange.layer.pipe(Layer.provide(ApiClient.layer))))
