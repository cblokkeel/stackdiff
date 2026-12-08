import { assert, describe, it } from "@effect/vitest"
import { ChunkId, CommitSha, ContentHash } from "./ids"
import {
  changedSinceReview,
  type ChunkReview,
  chunkReview,
  type Counts,
  firstToReview,
  type Mark,
  nextToReview,
  progress
} from "./review"

const id = ChunkId.make
const reviewedAt = CommitSha.make("3e1a9f0")

const chunk = (name: string, hash: string) => ({ id: id(name), hash: ContentHash.make(hash) })
const markOf = (name: string, hash: string): Mark => ({ chunk: id(name), hash: ContentHash.make(hash), head: reviewedAt })

const unreviewed: ChunkReview = { _tag: "Unreviewed" }
const reviewed: ChunkReview = { _tag: "Reviewed" }
const changed = (interdiff: Counts | null): ChunkReview => ({ _tag: "Changed", since: reviewedAt, interdiff })

describe("chunkReview (R04: reviewed is pinned to the content hash)", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<Mark>, Counts | null, ChunkReview]> = [
    ["never marked", [], null, unreviewed],
    ["marked at this hash", [markOf("04", "a1c9")], null, reviewed],
    ["rebased: new head, same content, so the same hash", [markOf("04", "a1c9")], null, reviewed],
    ["content changed since the mark", [markOf("04", "77aa")], { adds: 1, dels: 1 }, changed({ adds: 1, dels: 1 })],
    ["content changed and the reviewed commit is gone", [markOf("04", "77aa")], null, changed(null)],
    ["unmarked: only another chunk's mark is left", [markOf("05", "a1c9")], null, unreviewed]
  ]

  for (const [name, marks, interdiff, expected] of cases) {
    it(name, () => {
      const interdiffs = new Map(interdiff === null ? [] : [[id("04"), interdiff]])
      assert.deepStrictEqual(chunkReview(chunk("04", "a1c9"), marks, interdiffs), expected)
    })
  }
})

describe("changedSinceReview", () => {
  it("lists only marked chunks whose hash moved, with the head they were reviewed at", () => {
    const chunks = [chunk("04", "d04f"), chunk("05", "b2b2"), chunk("06", "c3c3")]
    const marks = [markOf("04", "a1c9"), markOf("05", "b2b2")]

    assert.deepStrictEqual(changedSinceReview(chunks, marks), [{ chunk: chunks[0], since: reviewedAt }])
  })
})

const stack = (...reviews: ReadonlyArray<ChunkReview>) =>
  reviews.map((review, index) => ({ id: id(`0${index + 1}`), review }))

describe("progress (R09)", () => {
  it("counts reviewed chunks; changed ones count as not reviewed", () => {
    assert.deepStrictEqual(progress(stack(reviewed, changed(null), unreviewed, reviewed)), { reviewed: 2, total: 4 })
  })

  it("is 0/0 for an empty stack", () => {
    assert.deepStrictEqual(progress([]), { reviewed: 0, total: 0 })
  })
})

describe("firstToReview (S-07: coming back)", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<ChunkReview>, string | undefined]> = [
    ["lands on the first unreviewed chunk", [reviewed, unreviewed, unreviewed], "02"],
    ["lands on a chunk changed since your review", [reviewed, reviewed, changed({ adds: 1, dels: 0 })], "03"],
    ["lands on the first chunk when everything is reviewed", [reviewed, reviewed], "01"],
    ["has nowhere to land in an empty stack", [], undefined]
  ]

  for (const [name, reviews, expected] of cases) {
    it(name, () => {
      assert.strictEqual(firstToReview(stack(...reviews)), expected)
    })
  }
})

describe("nextToReview (S-08: after Mark reviewed)", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<ChunkReview>, string, string | undefined]> = [
    ["skips reviewed chunks after the current one", [unreviewed, unreviewed, reviewed, unreviewed], "02", "04"],
    ["goes to a changed chunk", [unreviewed, reviewed, changed(null)], "01", "03"],
    ["wraps to an earlier chunk", [unreviewed, reviewed, unreviewed], "03", "01"],
    ["never returns the current chunk", [reviewed, unreviewed, reviewed], "02", undefined],
    ["stays when every other chunk is reviewed", [reviewed, reviewed], "01", undefined]
  ]

  for (const [name, reviews, current, expected] of cases) {
    it(name, () => {
      assert.strictEqual(nextToReview(stack(...reviews), id(current)), expected)
    })
  }
})
