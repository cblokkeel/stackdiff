import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Component } from "effect/ui"
import { HtmlScene } from "effect/ui/html/testing"
import { CommitSha, ContentHash } from "../../../src/domain/ids"
import { chunkFilesArgs, PrefetchChunkFiles } from "../queries/ChunkFiles"
import { PrefetchChunksNoDeps } from "./PrefetchChunks"

const head = CommitSha.make("a1c9e2f")
const chunks = [
  chunkFilesArgs({ hash: ContentHash.make("hash-1"), head, since: null, whitespace: "hide" }),
  chunkFilesArgs({ hash: ContentHash.make("hash-2"), head, since: CommitSha.make("approved"), whitespace: "hide" })
]

describe("PrefetchChunks", () => {
  it.effect("fetches the chunks it is given once, when it mounts", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(PrefetchChunksNoDeps, { chunks })
      s.expectExact(PrefetchChunkFiles.make({ chunks })).resolve(PrefetchChunkFiles, Component.noop)
    }))
})
