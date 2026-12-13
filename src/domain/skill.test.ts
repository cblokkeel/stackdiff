import { assert, describe, it } from "@effect/vitest"
import { type Found, installFor, installLine, shortPath } from "./skill"

describe("installFor: what skill install does with each target folder", () => {
  const cases: ReadonlyArray<readonly [string, Found, string]> = [
    ["writes a folder that is not there", { _tag: "Missing" }, "written  ~/.agents/skills/stackdiff"],
    ["updates a folder it wrote before", { _tag: "Directory" }, "updated  ~/.agents/skills/stackdiff"],
    [
      "leaves a symlink alone and says where it points",
      { _tag: "Symlink", to: "/code/stackdiff/skills/stackdiff" },
      "skipped  ~/.agents/skills/stackdiff (a symlink to /code/stackdiff/skills/stackdiff, left alone)"
    ],
    ["leaves a file alone", { _tag: "Other" }, "skipped  ~/.agents/skills/stackdiff (not a folder, left alone)"]
  ]

  for (const [name, found, line] of cases) {
    it(name, () => {
      assert.strictEqual(installLine("~/.agents/skills/stackdiff", installFor(found)), line)
    })
  }
})

describe("shortPath", () => {
  it("writes a path under home with ~", () => {
    assert.strictEqual(shortPath("/home/ada", "/home/ada/.claude/skills/stackdiff"), "~/.claude/skills/stackdiff")
  })

  it("keeps other paths whole, even one that only starts with the same letters", () => {
    assert.strictEqual(shortPath("/home/ada", "/home/adam/skills/stackdiff"), "/home/adam/skills/stackdiff")
  })
})
