import { Duration } from "effect"
import { UiHttpApi } from "effect/ui"
import { Api } from "../../../src/api/Api"
import { ApiClient } from "../services/ApiClient"

export class StackToolChoice extends UiHttpApi.QueryService<StackToolChoice>()("stackdiff/web/change/StackToolChoice", {
  api: Api,
  client: ApiClient,
  group: "prs",
  endpoint: "stackTool",
  staleTime: Duration.minutes(1)
}) {}
