import type { Html } from "effect/ui/html"
import "./SegmentedControl.css"

export type Segment<M> = {
  readonly label: string
  readonly active: boolean
  readonly onClick: M
}

export const SegmentedControl = <M>(h: Html.H<M>, props: {
  readonly label: string
  readonly segments: ReadonlyArray<Segment<M>>
}) =>
  h.div.class("segc").attr("role", "group").attr("aria-label", props.label).children(
    props.segments.map((segment) =>
      h.button.key(segment.label).class("seg").attr("type", "button")
        .attr("aria-pressed", segment.active ? "true" : "false")
        .on("click", segment.onClick)
        .children(segment.label)
    )
  )
