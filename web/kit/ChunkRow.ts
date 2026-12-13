import type { Html } from "effect/ui/html"
import "./ChunkRow.css"

export type ChunkRowState = "unreviewed" | "approved" | "current"

type ChunkRowProps = {
  readonly state: ChunkRowState
  readonly num: number
  readonly title: string
  readonly meta: string
  readonly changed?: string | undefined
  readonly note?: string | undefined
  readonly adds: number
  readonly dels: number
}

export const twoDigits = (num: number) => String(num).padStart(2, "0")
export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
export const fileCount = (files: number) => plural(files, "file", "files")

export const ChunkRow = <M>(h: Html.H<M>, props: ChunkRowProps) =>
  h.div.class("cr").attr("data-state", props.state).children(
    h.span.class("cr-sq"),
    h.span.class("cr-num").children(twoDigits(props.num)),
    h.div.class("cr-body").children(
      h.div.class("cr-title").children(props.title),
      h.div.class("cr-meta").children(
        props.changed === undefined
          ? h.span.class("cr-file").children(props.meta)
          : h.span.class("cr-changed").children(props.changed),
        props.note !== undefined && h.span.class("cr-note").children(props.note)
      )
    ),
    h.div.class("cr-stat").children(
      h.span.class("cr-add").children(`+${props.adds}`),
      h.span.class("cr-del").children(`−${props.dels}`)
    )
  )
