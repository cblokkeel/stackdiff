import type { Html } from "effect/ui/html"
import "./FileHeader.css"

export type FileHeaderProps = {
  readonly path: string
  readonly adds: number
  readonly dels: number
}

export const FileHeader = <M>(h: Html.H<M>, props: FileHeaderProps) =>
  h.div.class("fh").children(
    h.span.class("fh-path").children(props.path),
    h.span.class("fh-add").children(`+${props.adds}`),
    h.span.class("fh-del").children(`−${props.dels}`)
  )
