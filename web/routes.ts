import { Schema } from "effect"
import { Route, Router } from "effect/ui"
import { type Anchor, Side } from "../src/domain/comments"
import { ChunkId, FilePath, ReplyId } from "../src/domain/ids"
import { LineSpan } from "../src/domain/plan"

export const AppRoute = Route.union({
  Index: Route.make("/"),
  Overview: Route.make("/overview"),
  Chunk: Route.make("/chunk/:id", {
    params: { id: ChunkId },
    search: {
      file: Schema.optional(FilePath),
      side: Schema.optional(Side),
      lines: Schema.optional(LineSpan),
      fix: Schema.optional(ReplyId)
    }
  }),
  NotFound: Route.make("/*")
})

export const AppNavigation = Router.navigable(AppRoute)

type ChunkRoute = Extract<typeof AppRoute.Type, { readonly _tag: "Chunk" }>

export const linesHref = (chunk: ChunkId, { path, range: { side, start, end } }: Anchor) =>
  AppRoute.Chunk.href({ params: { id: chunk }, search: { file: path, side, lines: { start, end } } })

export const linesShown = ({ search: { file, side = "new", lines } }: ChunkRoute): Anchor | null =>
  file === undefined || lines === undefined ? null : { path: file, range: { side, ...lines } }

export const fixHref = (chunk: ChunkId, reply: ReplyId) => AppRoute.Chunk.href({ params: { id: chunk }, search: { fix: reply } })
