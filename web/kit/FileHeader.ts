import type { Html } from "effect/ui/html"
import "./FileHeader.css"
import { Tag } from "./Tag"

type FileHeaderProps = {
  readonly path: string
  readonly adds: number
  readonly dels: number
  readonly untracked: boolean
}

export const FileHeader = <M>(h: Html.H<M>, props: FileHeaderProps) =>
  h.div.class("fh").children(
    h.span.class("fh-path").children(props.path),
    props.untracked && Tag(h, { tone: "neutral", label: "untracked" }),
    h.span.class("fh-add").children(`+${props.adds}`),
    h.span.class("fh-del").children(`−${props.dels}`)
  )
