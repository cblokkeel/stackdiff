import type { Html } from "effect/ui/html"
import "./CommentCard.css"

type CommentCardProps<M> = {
  readonly initials: string
  readonly author: string
  readonly time: string
  readonly range: string
  readonly body: string
  readonly onDelete?: M | undefined
}

export const CommentCard = <M>(h: Html.H<M>, props: CommentCardProps<M>) =>
  h.div.class("cc").children(
    h.div.class("cc-head").children(
      h.span.class("cc-av").attr("aria-hidden", "true").children(props.initials),
      h.span.class("cc-author").children(props.author),
      h.span.class("cc-time").children(props.time),
      h.span.class("cc-range").children(props.range),
      props.onDelete !== undefined &&
        h.button.class("cc-delete").attr("type", "button").on("click", props.onDelete).children("Delete")
    ),
    h.p.class("cc-body").children(props.body)
  )
