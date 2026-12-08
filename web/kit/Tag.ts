import type { Html } from "effect/ui/html"
import "./Tag.css"

export type TagTone = "neutral" | "accent" | "add" | "del"

export const Tag = <M>(h: Html.H<M>, props: { readonly tone: TagTone; readonly label: string }) =>
  h.span.class("tag").attr("data-tone", props.tone).children(props.label)
