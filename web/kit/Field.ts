import type { Html } from "effect/ui/html"
import "./Field.css"

export const Field = <M>(h: Html.H<M>, props: {
  readonly label: string
  readonly hint: string
  readonly value: string
  readonly error: string | null
  readonly onInput: (value: string) => M
  readonly placeholder?: string
  readonly rows?: number
}) => {
  const invalid = props.error === null ? undefined : "true"
  const box = props.rows === undefined
    ? h.input.class("fld-box").attr("type", "text").attr("spellcheck", "false").attr("autocomplete", "off")
      .attr("placeholder", props.placeholder).attr("aria-invalid", invalid)
      .value(props.value).on("input", ({ value }) => props.onInput(value))
    : h.textarea.class("fld-box").attr("rows", String(props.rows)).attr("spellcheck", "false")
      .attr("placeholder", props.placeholder).attr("aria-invalid", invalid)
      .value(props.value).on("input", ({ value }) => props.onInput(value))
  return h.label.class("fld").attr("data-invalid", invalid).children(
    h.span.class("fld-head").children(
      h.span.class("fld-label").children(props.label),
      h.span.class("fld-hint").children(props.hint)
    ),
    box,
    props.error !== null && h.span.class("fld-error").children(props.error)
  )
}
