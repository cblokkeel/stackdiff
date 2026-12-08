import type { Html } from "effect/ui/html"
import "./Tag.css"

export type TagTone = "neutral" | "accent" | "add" | "del"

export const Tag = <M>(h: Html.H<M>, props: { readonly tone: TagTone; readonly label: string }) =>
  h.span.class("tag").attr("data-tone", props.tone).children(props.label)

export const TagLink = <M>(h: Html.H<M>, props: { readonly tone: TagTone; readonly label: string; readonly href: string }) =>
  h.a.class("tag").attr("data-tone", props.tone).attr("href", props.href).attr("target", "_blank").attr("rel", "noreferrer")
    .children(props.label)
