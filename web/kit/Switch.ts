import type { Html } from "effect/ui/html"
import "./Switch.css"

export const Switch = <M>(h: Html.H<M>, props: { readonly label: string; readonly on: boolean; readonly onClick: M }) =>
  h.button.class("sw").attr("type", "button").attr("role", "switch")
    .attr("aria-label", props.label)
    .attr("aria-checked", props.on ? "true" : "false")
    .on("click", props.onClick)
    .children(h.span.class("sw-knob"))
