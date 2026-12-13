import type { Html } from "effect/ui/html"
import "./Button.css"

type ButtonProps = {
  readonly tone: "primary" | "secondary" | "ghost"
  readonly label: string
  readonly kbd?: string
  readonly keyshortcuts?: string
}

const content = <M>(h: Html.H<M>, props: ButtonProps) => [
  h.span.class("btn-label").children(props.label),
  props.kbd !== undefined && h.span.class("btn-kbd").attr("aria-hidden", "true").children(props.kbd)
]

export const Button = <M>(h: Html.H<M>, props: ButtonProps & {
  readonly onClick: M
  readonly disabled?: string
  readonly busy?: boolean
  readonly title?: string
}) => {
  const busy = props.busy === true
  const off = busy || props.disabled !== undefined
  return h.button.class("btn").attr("type", "button").attr("data-tone", props.tone)
    .attr("aria-keyshortcuts", props.keyshortcuts ?? props.kbd)
    .attr("aria-disabled", off ? "true" : undefined)
    .attr("aria-busy", busy ? "true" : undefined)
    .attr("title", props.disabled ?? props.title)
    .on("click", () => off ? undefined : props.onClick)
    .children(...content(h, props))
}

export const ButtonLink = <M>(h: Html.H<M>, props: ButtonProps & { readonly href: string }) =>
  h.a.class("btn").attr("href", props.href).attr("data-tone", props.tone)
    .attr("aria-keyshortcuts", props.kbd)
    .children(...content(h, props))
