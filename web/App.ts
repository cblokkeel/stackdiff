import { Layer, Schema } from "effect"
import { Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import "./App.css"
import type { Page } from "../src/domain/review"
import { AskInChat } from "./change/components/AskInChat"
import { FileFocus } from "./change/components/FileFocus"
import { JumpTo } from "./change/components/JumpTo"
import { PushPreview } from "./change/components/PushPreview"
import { Rail, type RailAt } from "./change/components/Rail"
import { SidePanel } from "./change/components/SidePanel"
import { TopBar } from "./change/components/TopBar"
import { ChunkFiles } from "./change/queries/ChunkFiles"
import { LiveChange } from "./change/queries/LiveChange"
import { ApiClient } from "./change/services/ApiClient"
import { EmptyState } from "./components/EmptyState"
import { ChunkPage } from "./pages/chunk/ChunkPage"
import { IndexPage } from "./pages/IndexPage"
import { OverviewPage } from "./pages/overview/OverviewPage"
import { AppRoute, linesShown } from "./routes"

const elsewhere: RailAt = { _tag: "Elsewhere" }

const railAt = (route: typeof AppRoute.Type) =>
  AppRoute.match(route, {
    Index: () => elsewhere,
    Overview: (): RailAt => ({ _tag: "Overview" }),
    Chunk: (route): RailAt => ({ _tag: "Chunk", id: route.params.id }),
    NotFound: () => elsewhere
  })

const chatPage = (route: typeof AppRoute.Type) =>
  AppRoute.match(route, {
    Index: () => null,
    Overview: (): Page => ({ _tag: "Overview" }),
    Chunk: (route): Page => ({ _tag: "Chunk", id: route.params.id }),
    NotFound: () => null
  })

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute }
})

const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage
}).make({
  init: ($) => ({ route: $.props.route }),
  update: {
    ChangedRoute: (_, { route }) => ({ route })
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    Router.prefetch(AppRoute, {
      Index: () => [],
      Overview: () => [],
      Chunk: (route) =>
        route.search.fix === undefined
          ? [Router.page(ChunkPage, { id: route.params.id, shown: linesShown(route), fix: null })]
          : [],
      NotFound: () => []
    })
  ],
  head: () => [Head.titleTemplate((title) => `${title} · stackdiff`), HtmlHead.lang("en")],
  view: (h, { route }) => {
    const current = route._tag === "Chunk" ? route.params.id : null
    const chat = chatPage(route)
    return h.div.class("app").children(
      TopBar(h, { key: "top", props: { current } }),
      h.div.class("app-body").attr("data-chat", `${chat !== null}`).children(
        Rail(h, { key: "rail", props: { at: railAt(route) } }),
        h.main.class("app-main").children(
          AppRoute.match(route, {
            Index: (route) => IndexPage(h, { key: AppRoute.printPath(route) }),
            Overview: (route) => OverviewPage(h, { key: AppRoute.printPath(route) }),
            Chunk: (route) =>
              ChunkPage(h, {
                key: route.search.fix === undefined ? AppRoute.printPath(route) : `${AppRoute.printPath(route)} fix ${route.search.fix}`,
                props: { id: route.params.id, shown: linesShown(route), fix: route.search.fix ?? null }
              }),
            NotFound: () =>
              EmptyState(h, {
                title: "Page not found",
                children: [h.a.attr("href", AppRoute.Index.href()).children("Back to the review")]
              })
          })
        ),
        chat !== null && SidePanel(h, { key: "side", props: { page: chat } })
      )
    )
  }
})

export const App = AppNoDeps.pipe(
  Component.provide(Layer.mergeAll(LiveChange.layer, ChunkFiles.layer).pipe(Layer.provide(ApiClient.layer))),
  Component.provide([AskInChat, PushPreview, FileFocus, JumpTo])
)
