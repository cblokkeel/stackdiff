import type { Html } from "effect/ui/html"

export const CodeText = <M>(h: Html.H<M>, text: string) =>
  text.split("`").map((part, index) => index % 2 === 1 ? h.code(part) : part)
