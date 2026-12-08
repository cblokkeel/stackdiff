import type { Html } from "effect/ui/html"
import { changeAt, type ChangeView, fromRemovedChunks } from "../../../src/domain/view"
import { CommentThread } from "./CommentThread"
import "./RemovedChunkComments.css"

export const RemovedChunkComments = <M>(h: Html.H<M>, view: ChangeView) => {
  const comments = fromRemovedChunks(view)
  const change = changeAt(view)
  return comments.length > 0 &&
    h.section.class("removed-comments").attr("aria-label", "Comments from removed chunks").children(
      h.h2.class("removed-comments-title").children("Comments from removed chunks"),
      comments.map((comment) => CommentThread(h, { key: comment.id, props: { comment, change } }))
    )
}
