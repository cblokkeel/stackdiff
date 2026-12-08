import { BunHttpServer, BunRuntime } from "@effect/platform-bun"
import { Console, Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { parseArgs } from "node:util"
import { Api } from "../api/Api"
import { Git } from "../services/git/Git"
import { Handlers } from "./handlers"
import { HostGuard } from "./HostGuard"
import { SyncedChangeState } from "./Sync"
import { WebApp } from "./WebApp"

interface ServeOptions {
  readonly directory: string
  readonly baseRef?: string | undefined
  readonly port?: number | undefined
}

const ApiRoutes = HttpApiBuilder.layer(Api).pipe(Layer.provide(Handlers))

const serverLayer = (options: ServeOptions) =>
  HttpRouter.serve(Layer.mergeAll(ApiRoutes, WebApp, HostGuard), { disableListenLog: true }).pipe(
    Layer.provide(SyncedChangeState(options).pipe(Layer.provide(Git.layerAt(options.directory)))),
    Layer.provideMerge(BunHttpServer.layer({ hostname: "127.0.0.1", port: options.port ?? 0 }))
  )

export const serve = Effect.fn("serve")(function*(options: ServeOptions) {
  const services = yield* Layer.build(serverLayer(options))
  const { address } = Context.get(services, HttpServer.HttpServer)
  if (!("port" in address)) return yield* Effect.die("stackdiff only listens on TCP")
  return address.port
})

if (import.meta.main) {
  const { values } = parseArgs({ options: { base: { type: "string" }, port: { type: "string" } } })
  Effect.gen(function*() {
    const port = yield* serve({ directory: process.cwd(), baseRef: values.base, port: Number(values.port ?? 0) })
    yield* Console.log(`stackdiff listening on http://127.0.0.1:${port}`)
    return yield* Effect.never
  }).pipe(Effect.scoped, BunRuntime.runMain)
}
