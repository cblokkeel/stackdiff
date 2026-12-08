import { Effect } from "effect"
import { Command } from "effect/ui"
import { WriteVisit } from "../../../src/api/Api"
import { ApiClient } from "./ApiClient"

export class RecordVisit extends Command.Service<RecordVisit>()("stackdiff/web/change/RecordVisit", {
  args: { write: WriteVisit }
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ write }) => api.change.visit({ payload: write }).pipe(Effect.ignore)
  }))
}
