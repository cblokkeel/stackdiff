import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll } from "vitest"
import { Git } from "./Git"

const directories: Array<string> = []
afterAll(() => directories.forEach((directory) => rmSync(directory, { recursive: true, force: true })))

const tempDirectory = () => {
  const directory = mkdtempSync(join(tmpdir(), "stackdiff-git-"))
  directories.push(directory)
  return directory
}

const git = (directory: string, ...args: Array<string>) => {
  const result = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd: directory
  })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
}

const repoWithFeatureBranch = () => {
  const directory = tempDirectory()
  git(directory, "init", "-q", "-b", "main")
  writeFileSync(join(directory, "commit.ts"), "const a = 1\nconst b = 2\n")
  git(directory, "add", ".")
  git(directory, "commit", "-q", "-m", "base")
  git(directory, "checkout", "-q", "-b", "feature")
  writeFileSync(join(directory, "commit.ts"), "const a = 1\nconst b = 3\n")
  writeFileSync(join(directory, "batch.ts"), "export type WriteBatch = {}\n")
  git(directory, "add", ".")
  git(directory, "commit", "-q", "-m", "feature")
  return directory
}

describe("Git", () => {
  it.effect("diffs a branch against its merge base", () => {
    const directory = repoWithFeatureBranch()
    return Effect.gen(function*() {
      const git = yield* Git
      const head = yield* git.head
      const base = yield* git.mergeBase("main")
      const diff = yield* git.diff(base, head)

      assert.notStrictEqual(head, base)
      assert.deepStrictEqual(
        diff.files.map((file) => [file._tag, file.path]),
        [["Added", "batch.ts"], ["Modified", "commit.ts"]]
      )
    }).pipe(Effect.provide(Git.layerAt(directory)))
  })

  it.effect("fails with NotAGitRepository outside a repo", () => {
    const directory = tempDirectory()
    return Effect.gen(function*() {
      const git = yield* Git
      const error = yield* Effect.flip(git.head)

      assert.strictEqual(error._tag, "NotAGitRepository")
    }).pipe(Effect.provide(Git.layerAt(directory)))
  })
})
