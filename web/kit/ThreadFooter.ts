import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import "./ThreadFooter.css"

export type ThreadStatus = "open" | "sent" | "addressed" | "resolved"

export const ThreadFooter = <M, A extends View.Children<M>>(h: Html.H<M>, props: {
  readonly status: ThreadStatus
  readonly label: string
  readonly hint: string
  readonly actions: A
}) =>
  h.div.class("tf").attr("data-status", props.status).children(
    h.span.class("tf-badge").children(props.label),
    h.span.class("tf-hint").children(props.hint),
    h.div.class("tf-actions").children(props.actions)
  )
