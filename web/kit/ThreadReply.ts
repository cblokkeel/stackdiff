import type { Html } from "effect/ui/html"
import "./ThreadReply.css"

export type ThreadReplyProps = {
  readonly role: "agent" | "reviewer"
  readonly initials: string
  readonly author: string
  readonly time: string
  readonly body: string
}

export const ThreadReply = <M>(h: Html.H<M>, props: ThreadReplyProps) =>
  h.div.class("tr").attr("data-role", props.role).children(
    h.div.class("tr-head").children(
      h.span.class("tr-av").attr("aria-hidden", "true").children(props.initials),
      h.span.class("tr-author").children(props.author),
      props.role === "agent" && h.span.class("tr-tag").children("agent"),
      h.span.class("tr-time").children(props.time)
    ),
    h.p.class("tr-body").children(props.body)
  )
