import { Context, Effect, Layer, Predicate, Schedule, Schema } from "effect"
import { HttpClientError } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { Api } from "../../../src/api/Api"

export class ApiClient extends Context.Service<ApiClient, HttpApiClient.ForApi<typeof Api>>()(
  "stackdiff/web/change/ApiClient"
) {
  static readonly layer = Layer.effect(ApiClient, HttpApiClient.make(Api))
}

export const WriteFailure = Schema.Literals(["ChangeMoved", "Unsaved"])
export type WriteFailure = typeof WriteFailure.Type

export const settleWrite = <M>(outcome: { readonly saved: M; readonly failed: (failure: WriteFailure) => M }) =>
<E, R>(write: Effect.Effect<unknown, E, R>): Effect.Effect<M, never, R> =>
  write.pipe(
    Effect.retry({ schedule: Schedule.exponential("200 millis"), times: 2, while: HttpClientError.isHttpClientError }),
    Effect.match({
      onSuccess: () => outcome.saved,
      onFailure: (error) => outcome.failed(Predicate.isTagged(error, "ChangeMoved") ? "ChangeMoved" : "Unsaved")
    })
  )
