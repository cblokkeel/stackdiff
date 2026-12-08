import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { ChangeView } from "../../src/domain/view"
import "./EmptyState.css"

export const EmptyState = <M, C extends View.Children<M> = []>(h: Html.H<M>, options: {
  readonly title: string
  readonly children?: C
}) =>
  h.section.class("empty").children(
    h.h1.class("empty-title").children(options.title),
    h.p.class("empty-body").children(options.children ?? [])
  )

export const NoChanges = <M>(h: Html.H<M>, view: ChangeView) =>
  EmptyState(h, {
    title: "Nothing to review",
    children: ["No changes between ", h.code(view.base.ref), " and ", h.code(view.head.slice(0, 7)), "."]
  })
