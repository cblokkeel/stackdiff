import type { Html } from "effect/ui/html"
import "./Field.css"

export const Field = <M>(h: Html.H<M>, props: {
  readonly label: string
  readonly hint: string
  readonly value: string
  readonly error: string | null
  readonly onInput: (value: string) => M
}) =>
  h.label.class("fld").attr("data-invalid", props.error === null ? undefined : "true").children(
    h.span.class("fld-head").children(
      h.span.class("fld-label").children(props.label),
      h.span.class("fld-hint").children(props.hint)
    ),
    h.input.class("fld-box").attr("type", "text").attr("spellcheck", "false").attr("autocomplete", "off")
      .attr("aria-invalid", props.error === null ? undefined : "true")
      .value(props.value)
      .on("input", ({ value }) => props.onInput(value)),
    props.error !== null && h.span.class("fld-error").children(props.error)
  )
