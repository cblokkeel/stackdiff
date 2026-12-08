import type { Html } from "effect/ui/html"
import "./Kbd.css"

export const Kbd = <M>(h: Html.H<M>, key: string) => h.kbd.class("kbd").children(key)
