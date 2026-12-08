import { Effect } from "effect"
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"

export const HostGuard = HttpRouter.middleware(
  Effect.gen(function*() {
    const { address } = yield* HttpServer.HttpServer
    const allowedHosts = new Set("port" in address ? [`127.0.0.1:${address.port}`, `localhost:${address.port}`] : [])

    return (app) =>
      Effect.gen(function*() {
        const request = yield* HttpServerRequest.HttpServerRequest
        if (!allowedHosts.has(request.headers.host ?? "")) {
          return HttpServerResponse.text("Forbidden host", { status: 403 })
        }
        return yield* app
      })
  }),
  { global: true }
)
