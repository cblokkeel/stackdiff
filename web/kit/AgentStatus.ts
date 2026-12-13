import type { Html } from "effect/ui/html"
import "./AgentStatus.css"

export type AgentState = "waiting" | "working" | "offline" | "ended"

const parts = <M>(h: Html.H<M>, props: { readonly name: string; readonly label: string }) => [
  h.span.class("ag-ico").attr("aria-hidden", "true"),
  h.span.class("ag-name").children(props.name),
  h.span.class("ag-dot").attr("aria-hidden", "true"),
  h.span.class("ag-label").children(props.label)
]

export const AgentStatus = <M>(h: Html.H<M>, props: {
  readonly state: AgentState
  readonly name: string
  readonly label: string
  readonly onClick?: M
}) =>
  props.onClick === undefined
    ? h.span.class("ag").attr("data-state", props.state).attr("role", "status").children(...parts(h, props))
    : h.button.class("ag").attr("type", "button").attr("data-state", props.state)
      .attr("aria-label", `${props.name} · ${props.label}. End the session`)
      .attr("title", "End session")
      .on("click", props.onClick)
      .children(...parts(h, props))
