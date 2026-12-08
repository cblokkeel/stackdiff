import { BunHttpServer } from "@effect/platform-bun"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpClient, HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import { HostGuard } from "./HostGuard"

const Ping = HttpRouter.add("GET", "/ping", HttpServerResponse.text("pong"))

const TestServer = HttpRouter.serve(Layer.mergeAll(Ping, HostGuard), { disableLogger: true }).pipe(
  Layer.provideMerge(BunHttpServer.layerTest)
)

const statusWithHost = (hostname: string) =>
  Effect.gen(function*() {
    const { address } = yield* HttpServer.HttpServer
    const port = "port" in address ? address.port : 0
    const response = yield* HttpClient.get("/ping", { headers: { host: `${hostname}:${port}` } })
    return response.status
  })

layer(TestServer)("HostGuard", (it) => {
  it.effect("lets 127.0.0.1 and localhost through on the server's port", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual([yield* statusWithHost("127.0.0.1"), yield* statusWithHost("localhost")], [200, 200])
    }))

  it.effect("rejects any other host with 403", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* statusWithHost("evil.example"), 403)
    }))
})
