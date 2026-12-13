import { assert, describe, it } from "@effect/vitest"
import { Duration, Equal, Exit } from "effect"
import { CommitSha, ContentHash } from "../domain/ids"
import { chunkFilesKey, keepSuccesses } from "./diffCache"

const hash = ContentHash.make("hash-a")
const base = CommitSha.make("base")
const query = { head: CommitSha.make("one"), whitespace: "hide" } as const

describe("chunkFilesKey", () => {
  it("is the same for the same chunk, head, base, whitespace and since", () => {
    assert.isTrue(Equal.equals(chunkFilesKey(hash, base, query), chunkFilesKey(hash, base, { ...query })))
  })

  it("differs when anything the files depend on differs", () => {
    const key = chunkFilesKey(hash, base, query)
    const others = [
      chunkFilesKey(ContentHash.make("hash-b"), base, query),
      chunkFilesKey(hash, CommitSha.make("other-base"), query),
      chunkFilesKey(hash, base, { ...query, head: CommitSha.make("two") }),
      chunkFilesKey(hash, base, { ...query, whitespace: "show" }),
      chunkFilesKey(hash, base, { ...query, since: CommitSha.make("approved") })
    ]
    assert.deepStrictEqual(others.map((other) => Equal.equals(key, other)), [false, false, false, false, false])
  })
})

describe("keepSuccesses", () => {
  it("keeps a read that worked and drops one that failed", () => {
    assert.deepStrictEqual(
      [keepSuccesses(Exit.succeed([])), keepSuccesses(Exit.fail("ChunkNotFound")), keepSuccesses(Exit.die("boom"))].map(Duration.toMillis),
      [Infinity, 0, 0]
    )
  })
})
