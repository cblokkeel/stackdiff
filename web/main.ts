import { Effect, Layer } from "effect"
import { BrowserHost } from "effect/ui/html"
import { RailPreview } from "./screens/RailPreview"
import "./ui/base.css"
import { loadFonts } from "./ui/fonts"
import "./ui/tokens.css"

loadFonts()

const Main = Layer.suspend(() => BrowserHost.mount(RailPreview, {}, document.getElementById("app")!))

Layer.launch(Main).pipe(Effect.runFork)
