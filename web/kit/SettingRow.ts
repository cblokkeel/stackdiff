import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import "./SettingRow.css"

export const SettingRow = <M>(h: Html.H<M>, props: {
  readonly label: string
  readonly hint: string
  readonly control: View.Input<M>
}) =>
  h.div.class("srow").children(
    h.div.class("srow-text").children(
      h.span.class("srow-label").children(props.label),
      h.span.class("srow-hint").children(props.hint)
    ),
    h.div.class("srow-ctl").children(props.control)
  )
