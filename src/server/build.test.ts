import { assert, describe, it } from "@effect/vitest"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { hashOfFiles, thisBuild } from "./build"

describe("hashOfFiles", () => {
  const withFiles = (files: Record<string, string>, use: (root: string) => void) => {
    const root = mkdtempSync(join(tmpdir(), "stackdiff-build-"))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text)
    try {
      use(root)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it("does not depend on the order files are listed in", () =>
    withFiles({ "a.ts": "a", "b.ts": "b" }, (root) => {
      assert.strictEqual(hashOfFiles(root, ["a.ts", "b.ts"]), hashOfFiles(root, ["b.ts", "a.ts"]))
    }))

  it("changes when a file's text changes", () =>
    withFiles({ "a.ts": "a", "b.ts": "b" }, (root) => {
      const before = hashOfFiles(root, ["a.ts", "b.ts"])
      writeFileSync(join(root, "b.ts"), "b2")

      assert.notStrictEqual(hashOfFiles(root, ["a.ts", "b.ts"]), before)
    }))
})

describe("thisBuild", () => {
  it("runs from source here, so its id is the hash of the code", () => {
    assert.match(thisBuild.id, /^[0-9a-f]{12}$/)
    assert.isTrue(thisBuild.script[0]?.endsWith(join("src", "cli", "main.ts")))
  })
})
