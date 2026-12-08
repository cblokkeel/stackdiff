import { Effect, FileSystem, Path } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { fileURLToPath } from "node:url"

const webDirectory = fileURLToPath(new URL("../../dist/web", import.meta.url))

const notBuilt = HttpServerResponse.text("The web app is not built. Run `bun run build:web` in the stackdiff repo.", {
  status: 503
})

export const WebApp = HttpRouter.add(
  "GET",
  "*",
  Effect.fnUntraced(function*(request: HttpServerRequest.HttpServerRequest) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const pathname = new URL(request.url, "http://localhost").pathname
    if (pathname.startsWith("/api/")) return HttpServerResponse.empty({ status: 404 })

    const isFile = (file: string) =>
      fs.stat(file).pipe(
        Effect.map((info) => info.type === "File"),
        Effect.orElseSucceed(() => false)
      )

    const requested = path.join(webDirectory, decodeURIComponent(pathname))
    if (requested.startsWith(webDirectory + path.sep) && (yield* isFile(requested))) {
      return yield* HttpServerResponse.file(requested)
    }
    const index = path.join(webDirectory, "index.html")
    if (yield* isFile(index)) return yield* HttpServerResponse.file(index)
    return notBuilt
  })
)
