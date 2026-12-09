import { assert, describe, it } from "@effect/vitest"
import { ChunkId, CommitSha, ContentHash, SendId } from "./ids"
import {
  allApproved,
  type Approval,
  changedSinceApproval,
  type ChunkReview,
  chunkReview,
  type Counts,
  firstToApprove,
  nextToApprove,
  progress,
  type ReviewState,
  reviewState,
  type Send
} from "./review"

const id = ChunkId.make
const approvedAt = CommitSha.make("3e1a9f0")

const chunk = (name: string, hash: string) => ({ id: id(name), hash: ContentHash.make(hash) })
const approvalOf = (name: string, hash: string): Approval => ({
  chunk: id(name),
  hash: ContentHash.make(hash),
  head: approvedAt
})

const unreviewed: ChunkReview = { _tag: "Unreviewed" }
const approved: ChunkReview = { _tag: "Approved" }
const changed = (interdiff: Counts | null): ChunkReview => ({ _tag: "Changed", since: approvedAt, interdiff })

describe("chunkReview (R04: an approval is pinned to the content hash)", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<Approval>, Counts | null, ChunkReview]> = [
    ["never approved", [], null, unreviewed],
    ["approved at this hash", [approvalOf("04", "a1c9")], null, approved],
    ["rebased: new head, same content, so the same hash", [approvalOf("04", "a1c9")], null, approved],
    ["content changed since the approval", [approvalOf("04", "77aa")], { adds: 1, dels: 1 }, changed({ adds: 1, dels: 1 })],
    ["content changed and the approved commit is gone", [approvalOf("04", "77aa")], null, changed(null)],
    ["unapproved: only another chunk's approval is left", [approvalOf("05", "a1c9")], null, unreviewed]
  ]

  for (const [name, approvals, interdiff, expected] of cases) {
    it(name, () => {
      const interdiffs = new Map(interdiff === null ? [] : [[id("04"), interdiff]])
      assert.deepStrictEqual(chunkReview(chunk("04", "a1c9"), approvals, interdiffs), expected)
    })
  }
})

describe("changedSinceApproval", () => {
  it("lists only approved chunks whose hash moved, with the head they were approved at", () => {
    const chunks = [chunk("04", "d04f"), chunk("05", "b2b2"), chunk("06", "c3c3")]
    const approvals = [approvalOf("04", "a1c9"), approvalOf("05", "b2b2")]

    assert.deepStrictEqual(changedSinceApproval(chunks, approvals), [{ chunk: chunks[0], since: approvedAt }])
  })
})

const stack = (...reviews: ReadonlyArray<ChunkReview>) =>
  reviews.map((review, index) => ({ id: id(`0${index + 1}`), review }))

describe("progress (R09)", () => {
  it("counts approved chunks; changed ones count as not approved", () => {
    assert.deepStrictEqual(progress(stack(approved, changed(null), unreviewed, approved)), { approved: 2, total: 4 })
  })

  it("is 0/0 for an empty stack", () => {
    assert.deepStrictEqual(progress([]), { approved: 0, total: 0 })
  })
})

describe("allApproved: the change is approved when every chunk is", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<ChunkReview>, boolean]> = [
    ["every chunk approved at its current hash", [approved, approved, approved], true],
    ["one chunk left unreviewed", [approved, unreviewed, approved], false],
    ["one chunk changed since its approval", [approved, changed({ adds: 2, dels: 0 })], false],
    ["nothing approved", [unreviewed, unreviewed], false],
    ["an empty stack has nothing to approve", [], false]
  ]

  for (const [name, reviews, expected] of cases) {
    it(name, () => {
      assert.strictEqual(allApproved(stack(...reviews)), expected)
    })
  }
})

describe("firstToApprove (S-07: coming back)", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<ChunkReview>, string | undefined]> = [
    ["lands on the first chunk left to approve", [approved, unreviewed, unreviewed], "02"],
    ["lands on a chunk changed since you approved it", [approved, approved, changed({ adds: 1, dels: 0 })], "03"],
    ["lands on the first chunk when everything is approved", [approved, approved], "01"],
    ["has nowhere to land in an empty stack", [], undefined]
  ]

  for (const [name, reviews, expected] of cases) {
    it(name, () => {
      assert.strictEqual(firstToApprove(stack(...reviews)), expected)
    })
  }
})

describe("nextToApprove (S-08: after Approve)", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<ChunkReview>, string, string | undefined]> = [
    ["skips approved chunks after the current one", [unreviewed, unreviewed, approved, unreviewed], "02", "04"],
    ["goes to a changed chunk", [unreviewed, approved, changed(null)], "01", "03"],
    ["wraps to an earlier chunk", [unreviewed, approved, unreviewed], "03", "01"],
    ["never returns the current chunk", [approved, unreviewed, approved], "02", undefined],
    ["stays when every other chunk is approved", [approved, approved], "01", undefined]
  ]

  for (const [name, reviews, current, expected] of cases) {
    it(name, () => {
      assert.strictEqual(nextToApprove(stack(...reviews), id(current)), expected)
    })
  }
})

describe("reviewState: approved is derived from the chunks, comments from the content each Send covered", () => {
  const a1c9 = CommitSha.make("a1c9e2f")
  const seen = ContentHash.make("content-seen")
  const fixed = ContentHash.make("content-after-fix")
  const sendAt = (content: ContentHash): Send => ({ id: SendId.make(`s-${content}`), head: a1c9, content, summary: null })
  const cases: ReadonlyArray<
    readonly [string, ReadonlyArray<ChunkReview>, ContentHash, ReadonlyArray<Send>, number, ReviewState]
  > = [
    ["nothing sent or approved", [unreviewed, unreviewed], seen, [], 0, { _tag: "Unreviewed" }],
    ["some chunks approved", [approved, unreviewed], seen, [], 0, { _tag: "Unreviewed" }],
    ["every chunk approved", [approved, approved], seen, [], 0, { _tag: "Approved", openComments: 0 }],
    ["every chunk approved with open comments", [approved, approved], seen, [], 2, { _tag: "Approved", openComments: 2 }],
    ["S-16 comments sent", [approved, unreviewed], seen, [sendAt(seen)], 2, {
      _tag: "ReviewedWithComments",
      since: a1c9
    }],
    ["S-16 the next commit with a change after sending", [unreviewed], fixed, [sendAt(seen)], 2, { _tag: "Unreviewed" }],
    ["approving every chunk after sending wins", [approved, approved], seen, [sendAt(seen)], 1, {
      _tag: "Approved",
      openComments: 1
    }],
    ["S-18 a change after approving reopens a chunk", [approved, changed(null)], fixed, [], 0, { _tag: "Unreviewed" }],
    ["an empty stack is not approved", [], seen, [], 0, { _tag: "Unreviewed" }]
  ]

  for (const [name, reviews, content, sends, open, expected] of cases) {
    it(name, () => {
      assert.deepStrictEqual(reviewState(stack(...reviews), content, sends, open), expected)
    })
  }
})

