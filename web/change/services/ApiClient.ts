import { Context, Layer } from "effect"
import { HttpApiClient } from "effect/http-api"
import { Api } from "../../../src/api/Api"

export class ApiClient extends Context.Service<ApiClient, HttpApiClient.ForApi<typeof Api>>()(
  "stackdiff/web/change/ApiClient"
) {
  static readonly layer = Layer.effect(ApiClient, HttpApiClient.make(Api))
}
