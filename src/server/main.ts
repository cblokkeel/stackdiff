import { BunHttpServer } from "@effect/platform-bun"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api/Api"
import { Git } from "../services/git/Git"
import { StackTool } from "../services/stack-tool/StackTool"
import { Store } from "../services/store/Store"
import { registerServer } from "./daemon"
import { Handlers } from "./handlers"
import { HostGuard } from "./HostGuard"
import { ChangeState } from "./ChangeState"
import { WebApp } from "./WebApp"

interface ServeOptions {
  readonly baseRef?: string | undefined
  readonly port?: number | undefined
}

const ApiRoutes = HttpApiBuilder.layer(Api).pipe(Layer.provide(Handlers))

const serverLayer = (options: { readonly baseRef: string; readonly port: number }) =>
  HttpRouter.serve(Layer.mergeAll(ApiRoutes, WebApp, HostGuard), { disableListenLog: true, disableLogger: true }).pipe(
    Layer.provide(ChangeState.layer(options)),
    Layer.provide(StackTool.layer),
    Layer.provideMerge(Store.layer),
    Layer.provideMerge(BunHttpServer.layer({ hostname: "127.0.0.1", port: options.port }))
  )

export const serve = Effect.fn("serve")(function*(options: ServeOptions) {
  const git = yield* Git
  const baseRef = options.baseRef ?? (yield* git.defaultBase)
  const services = yield* Layer.build(serverLayer({ baseRef, port: options.port ?? 0 })).pipe(
    Effect.catchCause(() => Layer.build(serverLayer({ baseRef, port: 0 })))
  )
  const { address } = Context.get(services, HttpServer.HttpServer)
  if (!("port" in address)) return yield* Effect.die("stackdiff only listens on TCP")
  yield* registerServer({ pid: process.pid, port: address.port, base: baseRef })
  return { port: address.port, baseRef }
})
