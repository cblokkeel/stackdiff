import type { Html } from "effect/ui/html"
import { shownIn } from "../../../src/domain/comments"
import { changeAt, type ChangeView, fromRemovedChunks, listeningAgent } from "../../../src/domain/view"
import { CommentThread } from "./CommentThread"
import "./RemovedChunkComments.css"

export const RemovedChunkComments = <M>(h: Html.H<M>, view: ChangeView) => {
  const comments = fromRemovedChunks(view)
  const change = changeAt(view)
  const agent = listeningAgent(view)
  const chunks = [...new Set(comments.map(shownIn))]
  return comments.length > 0 &&
    h.section.class("removed-comments").attr("aria-label", "Comments from removed chunks").children(
      h.h2.class("removed-comments-title").children("Comments from removed chunks"),
      chunks.map((chunk) =>
        h.section.key(chunk).class("removed-comments-chunk").attr("aria-label", `From removed chunk ${chunk}`).children(
          h.h3.class("removed-comments-from").children(`from removed chunk ${chunk}`),
          comments.filter((comment) => shownIn(comment) === chunk).map((comment) =>
            CommentThread(h, { key: comment.id, props: { comment, change, agent } })
          )
        )
      )
    )
}
