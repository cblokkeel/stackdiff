import type { Html } from "effect/ui/html"
import "./Field.css"

export const Field = <M>(h: Html.H<M>, props: {
  readonly label: string
  readonly hint: string
  readonly multiline: boolean
  readonly value: string
  readonly onInput: (value: string) => M
}) =>
  h.label.class("fld").attr("data-multiline", String(props.multiline)).children(
    h.span.class("fld-head").children(
      h.span.class("fld-label").children(props.label),
      h.span.class("fld-hint").children(props.hint)
    ),
    props.multiline
      ? h.textarea.class("fld-box").attr("rows", "5").value(props.value).on("input", ({ value }) => props.onInput(value))
      : h.input.class("fld-box").attr("type", "text").value(props.value).on("input", ({ value }) => props.onInput(value))
  )
