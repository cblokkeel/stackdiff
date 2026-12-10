import type { Html } from "effect/ui/html"
import { twoDigits } from "./ChunkRow"
import "./ShipChunkRow.css"

export const ShipChunkRow = <M>(h: Html.H<M>, props: {
  readonly num: number
  readonly title: string
  readonly branch: string | null
  readonly onto: string
  readonly adds: number
  readonly dels: number
}) =>
  h.li.class("sr").children(
    h.span.class("sr-num").children(twoDigits(props.num)),
    h.span.class("sr-text").children(
      h.span.class("sr-title").children(props.title),
      props.branch !== null && h.span.class("sr-branch").children(props.branch)
    ),
    h.span.class("sr-onto").children(`PR on ${props.onto}`),
    h.span.class("sr-stat").children(
      h.span.class("sr-add").children(`+${props.adds}`),
      h.span.class("sr-del").children(`−${props.dels}`)
    )
  )
