import { Duration } from "effect"
import { UiHttpApi } from "effect/ui"
import { Api } from "../../../src/api/Api"
import { ApiClient } from "../services/ApiClient"

export class SavedShipSettings extends UiHttpApi.QueryService<SavedShipSettings>()("stackdiff/web/change/SavedShipSettings", {
  api: Api,
  client: ApiClient,
  group: "prs",
  endpoint: "shipSettings",
  staleTime: Duration.minutes(1)
}) {}
