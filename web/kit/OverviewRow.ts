import type { Html } from "effect/ui/html"
import "./OverviewRow.css"

export type OverviewRowProps = {
  readonly state: "default" | "current"
  readonly title: string
  readonly meta: string
}

export const OverviewRow = <M>(h: Html.H<M>, props: OverviewRowProps) =>
  h.div.class("ov").attr("data-state", props.state).children(
    h.span.class("ov-ic").attr("aria-hidden", "true"),
    h.div.class("ov-body").children(
      h.div.class("ov-title").children(props.title),
      h.div.class("ov-meta").children(props.meta)
    )
  )
