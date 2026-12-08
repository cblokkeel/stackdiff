import { Effect, Schedule, Schema, Stream } from "effect"
import { Query } from "effect/ui"
import { ChangeView } from "../../../src/domain/view"
import { ApiClient } from "../services/ApiClient"

class ViewStreamEnded extends Schema.TaggedError<ViewStreamEnded>()("ViewStreamEnded", {}) {}

export class LiveChange extends Query.StreamService<LiveChange>()("stackdiff/web/change/LiveChange", {
  success: ChangeView
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const api = yield* ApiClient
      return () =>
        Stream.unwrap(api.change.view()).pipe(
          Stream.concat(Stream.fail(new ViewStreamEnded())),
          Stream.tapError(() => Query.reconnecting),
          Stream.retry(Schedule.spaced("1 second")),
          Stream.orDie
        )
    })
  )
}
