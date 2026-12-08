import type { Html } from "effect/ui/html"
import "./CommentCard.css"

export type CommentCardProps = {
  readonly initials: string
  readonly author: string
  readonly time: string
  readonly range: string
  readonly body: string
}

export const CommentCard = <M>(h: Html.H<M>, props: CommentCardProps) =>
  h.div.class("cc").children(
    h.div.class("cc-head").children(
      h.span.class("cc-av").attr("aria-hidden", "true").children(props.initials),
      h.span.class("cc-author").children(props.author),
      h.span.class("cc-time").children(props.time),
      h.span.class("cc-range").children(props.range)
    ),
    h.p.class("cc-body").children(props.body)
  )
