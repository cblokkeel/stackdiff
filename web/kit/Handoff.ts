import type { Html } from "effect/ui/html"
import "./Handoff.css"

export type HandoffProps = {
  readonly symbol: string
  readonly from: string
  readonly to: string
  readonly note: string
}

export const Handoff = <M>(h: Html.H<M>, props: HandoffProps) =>
  h.div.class("ho").children(
    h.div.class("ho-sym").children(props.symbol),
    h.div.class("ho-route").children(
      h.span.class("ho-from").children(props.from),
      h.span.class("ho-arrow").attr("aria-label", "to"),
      h.span.class("ho-to").children(props.to)
    ),
    h.div.class("ho-note").children(props.note)
  )
