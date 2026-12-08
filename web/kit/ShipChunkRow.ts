import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Checkbox } from "./Checkbox"
import { twoDigits } from "./ChunkRow"
import "./ShipChunkRow.css"

export const ShipChunkRow = <M, T extends View.Children<M>>(h: Html.H<M>, props: {
  readonly checked: boolean
  readonly num: number
  readonly title: string
  readonly files: string
  readonly adds: number
  readonly dels: number
  readonly tags: T
  readonly onToggle: M
}) =>
  h.button.class("sr").attr("type", "button").attr("role", "checkbox")
    .attr("aria-checked", props.checked ? "true" : "false")
    .attr("data-checked", String(props.checked))
    .on("click", props.onToggle)
    .children(
      h.span.class("sr-box").children(Checkbox(h, { checked: props.checked })),
      h.span.class("sr-num").children(twoDigits(props.num)),
      h.span.class("sr-main").children(
        h.span.class("sr-title").children(props.title),
        h.span.class("sr-tags").children(props.tags)
      ),
      h.span.class("sr-files").children(props.files),
      h.span.class("sr-stat").children(
        h.span.class("sr-add").children(`+${props.adds}`),
        h.span.class("sr-del").children(`−${props.dels}`)
      )
    )
