import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import "./ChatMessage.css"

export const ChatMessage = <M, B extends View.Children<M>>(h: Html.H<M>, props: {
  readonly role: "user" | "assistant"
  readonly initials: string
  readonly author: string
  readonly time: string
  readonly body: B
}) =>
  h.div.class("cm").attr("data-role", props.role).children(
    h.div.class("cm-head").children(
      h.span.class("cm-av").attr("aria-hidden", "true").children(props.initials),
      h.span.class("cm-author").children(props.author),
      h.span.class("cm-time").children(props.time)
    ),
    h.div.class("cm-body").children(props.body)
  )
