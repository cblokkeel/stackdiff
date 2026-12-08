import type { Html } from "effect/ui/html"
import "./Checkbox.css"

export const Checkbox = <M>(h: Html.H<M>, props: { readonly checked: boolean }) =>
  h.span.class("cb").attr("data-checked", String(props.checked)).attr("aria-hidden", "true").children(
    h.span.class("cb-tick")
  )
