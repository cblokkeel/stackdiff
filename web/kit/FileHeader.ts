import type { Html } from "effect/ui/html"
import "./FileHeader.css"
import { Tag } from "./Tag"

type FileHeaderProps<M> = {
  readonly path: string
  readonly adds: number
  readonly dels: number
  readonly untracked: boolean
  readonly collapsed: boolean
  readonly onToggle: M
}

export const FileHeader = <M>(h: Html.H<M>, props: FileHeaderProps<M>) =>
  h.button.class("fh").attr("type", "button")
    .attr("aria-expanded", props.collapsed ? "false" : "true")
    .attr("title", props.collapsed ? "Show this file" : "Hide this file")
    .on("click", props.onToggle)
    .children(
      h.span.class("fh-chev").attr("aria-hidden", "true"),
      h.span.class("fh-path").children(props.path),
      props.untracked && Tag(h, { tone: "neutral", label: "untracked" }),
      h.span.class("fh-add").children(`+${props.adds}`),
      h.span.class("fh-del").children(`−${props.dels}`)
    )
