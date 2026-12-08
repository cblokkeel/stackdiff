import type { Html } from "effect/ui/html"
import "./ThreadReply.css"

export type ThreadReplyProps = {
  readonly role: "agent" | "reviewer"
  readonly initials: string
  readonly author: string
  readonly time: string
  readonly body: string
  readonly commit?: string | undefined
  readonly fixedIn?: { readonly label: string; readonly href: string } | undefined
}

export const ThreadReply = <M>(h: Html.H<M>, props: ThreadReplyProps) =>
  h.div.class("tr").attr("data-role", props.role).children(
    h.div.class("tr-head").children(
      h.span.class("tr-av").attr("aria-hidden", "true").children(props.initials),
      h.span.class("tr-author").children(props.author),
      props.role === "agent" && h.span.class("tr-tag").children("agent"),
      h.span.class("tr-time").children(props.time),
      props.commit !== undefined &&
        h.span.class("tr-commit").children(
          h.span.class("tr-commit-l").children("Addressed in"),
          props.fixedIn !== undefined && [
            h.a.class("tr-commit-chunk").attr("href", props.fixedIn.href).children(props.fixedIn.label),
            h.span.class("tr-commit-l").children("·")
          ],
          h.span(props.commit)
        )
    ),
    h.p.class("tr-body").children(props.body)
  )
