import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { AtomRegistry } from "effect/reactivity"
import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter } from "effect/ui/html"
import { App } from "./App"
import "./kit/base.css"
import { loadFonts } from "./kit/fonts"
import "./kit/tokens.css"
import { AppRoute } from "./routes"

loadFonts()

const Main = Layer.suspend(() => BrowserHost.mount(App, Router.props(AppRoute), document.getElementById("app")!)).pipe(
  Layer.provide([BrowserRouter.layer({ routes: AppRoute }), FetchHttpClient.layer, AtomRegistry.layer])
)

Layer.launch(Main).pipe(Effect.runFork)
