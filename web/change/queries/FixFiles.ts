import { Duration } from "effect"
import { UiHttpApi } from "effect/ui"
import { Api } from "../../../src/api/Api"
import { ApiClient } from "../services/ApiClient"

export class FixFiles extends UiHttpApi.QueryService<FixFiles>()("stackdiff/web/change/FixFiles", {
  api: Api,
  client: ApiClient,
  group: "change",
  endpoint: "fix",
  staleTime: Duration.infinity
}) {}
