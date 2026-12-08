import { Route, Router } from "effect/ui"
import { ChunkId } from "../src/domain/ids"

export const AppRoute = Route.union({
  Index: Route.make("/"),
  Overview: Route.make("/overview"),
  Chunk: Route.make("/chunk/:id", { params: { id: ChunkId } }),
  NotFound: Route.make("/*")
})

export const AppNavigation = Router.navigable(AppRoute)
