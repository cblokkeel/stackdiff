import type { Html } from "effect/ui/html"
import { fixLink, type FixSize } from "../../../src/domain/comments"
import type { FilePath } from "../../../src/domain/ids"
import { fileCount } from "../../kit/ChunkRow"
import { FixDiff } from "./FixDiff"
import "./ThreadFix.css"

const WholeFix = <M>(h: Html.H<M>, files: number, href: string) =>
  h.a.class("thread-fix-whole").attr("href", href).children(`Whole fix · ${fileCount(files)}`)

export const ThreadFix = <M>(h: Html.H<M>, input: {
  readonly size: FixSize
  readonly paths: ReadonlyArray<FilePath>
  readonly opened: boolean
  readonly shown: boolean
  readonly toggle: M
  readonly wholeHref: string
}) => {
  const link = fixLink(input.size)
  switch (link._tag) {
    case "NoChange":
      return h.div.class("thread-fix").children(h.span.class("thread-fix-none").children("No code changed"))
    case "Elsewhere":
      return h.div.class("thread-fix").children(WholeFix(h, link.files, input.wholeHref))
    case "InFile":
      return h.div.class("thread-fix").children(
        h.button.class("thread-fix-toggle").attr("type", "button").attr("aria-expanded", `${input.shown}`)
          .on("click", input.toggle)
          .children(
            input.shown ? "Hide fix" : "Show fix",
            " ",
            h.span.class("thread-fix-add").children(`+${link.adds}`),
            " ",
            h.span.class("thread-fix-del").children(`−${link.dels}`)
          ),
        input.opened &&
          h.div.class("thread-fix-diff").attr("hidden", input.shown ? undefined : "hidden").children(
            FixDiff(h, { key: `fix ${input.size.reply}`, props: { reply: input.size.reply, only: input.paths, layout: "unified" } })
          ),
        input.shown && link.whole !== null && WholeFix(h, link.whole, input.wholeHref)
      )
  }
}
