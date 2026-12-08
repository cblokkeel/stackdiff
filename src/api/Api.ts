import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { FileDiff } from "../domain/diff"
import { ChunkId, CommitSha, ContentHash } from "../domain/ids"
import { DiffSettings, Mark } from "../domain/review"
import { ChangeView } from "../domain/view"

export class ChunkNotFound extends Schema.TaggedError<ChunkNotFound>()("ChunkNotFound", {
  hash: ContentHash
}, { httpApiStatus: 404 }) {}

export const ChunkDiffQuery = Schema.Struct({
  whitespace: DiffSettings.fields.whitespace,
  since: Schema.optional(CommitSha)
})
export type ChunkDiffQuery = typeof ChunkDiffQuery.Type

class ChangeGroup extends HttpApiGroup.make("change")
  .add(
    HttpApiEndpoint.get("view", "/change/view", {
      success: HttpApiSchema.StreamSse({ data: ChangeView })
    }),
    HttpApiEndpoint.get("chunk", "/chunks/:hash", {
      params: { hash: ContentHash },
      query: ChunkDiffQuery.fields,
      success: Schema.Array(FileDiff),
      error: ChunkNotFound
    }),
    HttpApiEndpoint.post("mark", "/review/mark", { payload: Mark }),
    HttpApiEndpoint.post("unmark", "/review/unmark", { payload: Schema.Struct({ chunk: ChunkId }) }),
    HttpApiEndpoint.put("setDiffSettings", "/settings/diff", { payload: DiffSettings })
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
