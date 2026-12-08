import { Duration } from "effect"
import { UiHttpApi } from "effect/ui"
import { Api } from "../../../src/api/Api"
import { ApiClient } from "../services/ApiClient"

export class ChunkFiles extends UiHttpApi.QueryService<ChunkFiles>()("stackdiff/web/change/ChunkFiles", {
  api: Api,
  client: ApiClient,
  group: "change",
  endpoint: "chunk",
  staleTime: Duration.infinity
}) {}
