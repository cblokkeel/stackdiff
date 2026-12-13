import type { Html } from "effect/ui/html"
import "./Tabs.css"

type Tab<M> = {
  readonly label: string
  readonly count?: number | undefined
  readonly selected: boolean
  readonly onClick: M
}

export const Tabs = <M>(h: Html.H<M>, props: { readonly label: string; readonly tabs: ReadonlyArray<Tab<M>> }) =>
  h.div.class("tabs").attr("role", "tablist").attr("aria-label", props.label).children(
    props.tabs.map((tab) =>
      h.button.key(tab.label).class("tab").attr("type", "button").attr("role", "tab")
        .attr("aria-selected", tab.selected ? "true" : "false")
        .on("click", tab.onClick)
        .children(
          tab.label,
          tab.count !== undefined && h.span.class("tab-count").children(String(tab.count))
        )
    )
  )
