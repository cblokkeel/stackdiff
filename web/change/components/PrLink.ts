import type { Html } from "effect/ui/html"
import { prSite, type PrView } from "../../../src/domain/ship"
import "./PrLink.css"

export const PrLink = <M>(h: Html.H<M>, pr: PrView, label: string) =>
  h.a.class("pr-link").attr("href", pr.url).attr("target", "_blank").attr("rel", "noreferrer")
    .attr("title", `Open PR #${pr.number} in ${prSite(pr.url)}`)
    .children(label, h.span.attr("aria-hidden", "true").children(" ↗"))
