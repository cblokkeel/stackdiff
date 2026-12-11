import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"
import type { Anchor } from "../src/domain/comments"
import { ChunkId, FilePath } from "../src/domain/ids"
import { AppRoute, linesHref, linesShown } from "./routes"

const chunk = ChunkId.make("commit-draft")
const path = FilePath.make("src/frames/commit.ts")

const shownAt = (url: string) =>
  Option.getOrThrow(AppRoute.parse(url).pipe(Option.map((route) => route._tag === "Chunk" ? linesShown(route) : "not a chunk")))

describe("lines in a chunk's URL (a chat quote links to them)", () => {
  const cases: ReadonlyArray<readonly [string, Anchor]> = [
    ["new lines", { path, range: { side: "new", start: 145, end: 156 } }],
    ["one line", { path, range: { side: "new", start: 53, end: 53 } }],
    ["deleted lines of the base file", { path, range: { side: "old", start: 2, end: 4 } }]
  ]
  for (const [name, anchor] of cases) {
    it(`reads back ${name} from the link`, () => assert.deepStrictEqual(shownAt(linesHref(chunk, anchor)), anchor))
  }

  it("shows no lines without a file or without lines, and new lines when the side is left out", () =>
    assert.deepStrictEqual(
      [
        shownAt("/chunk/commit-draft"),
        shownAt("/chunk/commit-draft?lines=3-4"),
        shownAt("/chunk/commit-draft?file=a.ts"),
        shownAt("/chunk/commit-draft?file=a.ts&lines=3-4")
      ],
      [null, null, null, { path: FilePath.make("a.ts"), range: { side: "new", start: 3, end: 4 } }]
    ))
})
