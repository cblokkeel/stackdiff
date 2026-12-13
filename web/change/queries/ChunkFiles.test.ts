import { assert, describe, it } from "@effect/vitest"
import { ChunkId, CommitSha, ContentHash } from "../../../src/domain/ids"
import type { ChunkReview } from "../../../src/domain/review"
import type { ChangeView, ChunkSummary } from "../../../src/domain/view"
import { commentAt, commitChunk, openAt } from "../components/testComments"
import { chunkFilesArgs, chunkPageFiles, threadChunkFiles } from "./ChunkFiles"

const head = CommitSha.make("a1c9e2f")
const approvedAt = CommitSha.make("approved")

const chunk = (num: number, id: ChunkId, review: ChunkReview = { _tag: "Unreviewed" }): ChunkSummary => ({
  id,
  hash: ContentHash.make(`hash-${num}`),
  num,
  title: id,
  summary: null,
  dependsOn: [],
  files: [],
  review,
  adds: 1,
  dels: 0
})

const batchChunk = ChunkId.make("file:src/frames/batch.ts")
const writerChunk = ChunkId.make("file:src/frames/writer.ts")

const viewWith = (chunks: ReadonlyArray<ChunkSummary>, comments: ChangeView["comments"] = []): ChangeView => ({
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head,
  untracked: [],
  chunker: { _tag: "PerFile" },
  overview: null,
  chunks,
  totals: { files: chunks.length, adds: chunks.length, dels: 0 },
  progress: { approved: 0, total: chunks.length },
  comments,
  unsent: 0,
  chat: [],
  session: null,
  prs: [],
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "hide" },
  lastVisit: null
})

describe("chunkFilesArgs", () => {
  it("asks for a chunk at a head and whitespace setting, and adds since only for an interdiff", () => {
    const hash = ContentHash.make("hash-1")
    assert.deepStrictEqual(
      [
        chunkFilesArgs({ hash, head, since: null, whitespace: "hide" }),
        chunkFilesArgs({ hash, head, since: approvedAt, whitespace: "show" })
      ],
      [
        { params: { hash }, query: { head, whitespace: "hide" } },
        { params: { hash }, query: { head, whitespace: "show", since: approvedAt } }
      ]
    )
  })
})

describe("chunkPageFiles (what a chunk page asks for when it opens)", () => {
  it("asks for the full chunk when it is not changed since approval", () =>
    assert.deepStrictEqual(chunkPageFiles(viewWith([]), chunk(1, batchChunk)), {
      params: { hash: ContentHash.make("hash-1") },
      query: { head, whitespace: "hide" }
    }))

  it("asks for what changed since approval when the chunk changed", () => {
    const changed = chunk(1, batchChunk, { _tag: "Changed", since: approvedAt, interdiff: { adds: 2, dels: 1 } })
    assert.deepStrictEqual(chunkPageFiles(viewWith([changed]), changed).query, { head, whitespace: "hide", since: approvedAt })
  })
})

describe("threadChunkFiles (which chunks the Threads tab fetches ahead)", () => {
  it("fetches each chunk with a thread, but not the chunk you are on or chunks without threads", () => {
    const view = viewWith(
      [chunk(1, batchChunk), chunk(2, commitChunk), chunk(3, writerChunk)],
      [openAt("c1", 4, 5), commentAt("c2", { _tag: "Resolved", place: null })]
    )
    assert.deepStrictEqual(
      [threadChunkFiles(view, batchChunk).map((args) => args.params.hash), threadChunkFiles(view, commitChunk)],
      [[ContentHash.make("hash-2")], []]
    )
  })
})
