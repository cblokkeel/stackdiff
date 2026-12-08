import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { FileDiff } from "../domain/diff"
import { ContentHash } from "../domain/ids"
import { ChangeView } from "../domain/view"

export class ChunkNotFound extends Schema.TaggedError<ChunkNotFound>()("ChunkNotFound", {
  hash: ContentHash
}, { httpApiStatus: 404 }) {}

class ChangeGroup extends HttpApiGroup.make("change")
  .add(
    HttpApiEndpoint.get("view", "/change/view", {
      success: HttpApiSchema.StreamSse({ data: ChangeView })
    }),
    HttpApiEndpoint.get("chunk", "/chunks/:hash", {
      params: { hash: ContentHash },
      success: Schema.Array(FileDiff),
      error: ChunkNotFound
    })
  )
{}

class SystemGroup extends HttpApiGroup.make("system")
  .add(
    HttpApiEndpoint.get("health", "/health", {
      success: Schema.Struct({ version: Schema.String })
    })
  )
{}

export class Api extends HttpApi.make("stackdiff").add(ChangeGroup).add(SystemGroup).prefix("/api") {}
