import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import packageJson from "../../package.json" with { type: "json" }
import { Api } from "../api/Api"
import { ChangeState } from "./ChangeState"

const ChangeHandlers = HttpApiBuilder.group(
  Api,
  "change",
  Effect.fnUntraced(function*(handlers) {
    const state = yield* ChangeState
    return handlers.handleAll({
      view: () => Effect.succeed(state.views),
      chunk: ({ params, query }) => state.chunkFiles(params.hash, query),
      mark: ({ payload }) => state.mark(payload),
      unmark: ({ payload }) => state.unmark(payload.chunk),
      setDiffSettings: ({ payload }) => state.setDiffSettings(payload)
    })
  })
)

const SystemHandlers = HttpApiBuilder.group(
  Api,
  "system",
  (handlers) => handlers.handle("health", () => Effect.succeed({ version: packageJson.version }))
)

export const Handlers = Layer.mergeAll(ChangeHandlers, SystemHandlers)
