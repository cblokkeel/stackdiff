import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component } from "effect/ui"
import { Html } from "effect/ui/html"
import { readOnly } from "../../../src/domain/view"
import { LiveChange } from "../queries/LiveChange"
import { PrActions } from "./PrActions"
import { SendButton } from "./SendButton"
import { ApiClient } from "../services/ApiClient"
import "./ReviewActions.css"

export const ReviewActionsNoDeps = Html.component({
  name: "ReviewActions",
  model: Schema.Null,
  message: Schema.Never,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: () => null,
  update: {},
  view: (h) => {
    if (!AsyncResult.isSuccess(h.queries.change)) return h.div.class("ra")
    const locked = readOnly(h.queries.change.value)
    return h.div.class("ra").children(
      locked !== null && h.span.class("ra-locked").attr("title", locked).children("read-only"),
      SendButton(h, { key: "send-all", props: { chunk: null } }),
      PrActions(h, { key: "pr-actions" })
    )
  }
})

export const ReviewActions = ReviewActionsNoDeps.pipe(
  Component.provide(LiveChange.layer.pipe(Layer.provide(ApiClient.layer)))
)
