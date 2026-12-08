import type { Html } from "effect/ui/html"
import "./ViewMenuTrigger.css"

export const ViewMenuTriggerContent = <M>(h: Html.H<M>, props: { readonly label: string; readonly value: string }) => [
  h.span.class("vmt-icon").attr("aria-hidden", "true"),
  h.span.class("vmt-label").children(props.label),
  h.span.class("vmt-value").children(props.value),
  h.span.class("vmt-chev").attr("aria-hidden", "true")
]
