import { afterAll, assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PrNumber, ShipId } from "../domain/ids"
import { BranchTemplate } from "../domain/ship"
import { Git } from "../services/git/Git"
import { StackTool } from "../services/stack-tool/StackTool"
import { Store } from "../services/store/Store"
import { ChangeState } from "./ChangeState"

const directories: Array<string> = []
afterAll(() => directories.forEach((directory) => rmSync(directory, { recursive: true, force: true })))

const git = (directory: string, ...args: ReadonlyArray<string>) => {
  const result = Bun.spawnSync(
    ["git", "-c", "user.name=test", "-c", "user.email=test@stackdiff.invalid", "-c", "commit.gpgsign=false", ...args],
    { cwd: directory }
  )
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`)
  return result.stdout.toString()
}

const uncommittedWork = () => {
  const directory = mkdtempSync(join(tmpdir(), "stackdiff-worktree-"))
  directories.push(directory)
  git(directory, "init", "--quiet", "--initial-branch", "main")
  writeFileSync(join(directory, "a.ts"), "export const a = 1\n")
  writeFileSync(join(directory, "c.ts"), "export const c = 1\n")
  writeFileSync(join(directory, "d.ts"), "export const d = 1\n")
  git(directory, "add", "--all")
  git(directory, "commit", "--quiet", "--message", "start")
  git(directory, "switch", "--quiet", "--create", "feature")
  writeFileSync(join(directory, "a.ts"), "export const a = 2\n")
  git(directory, "add", "a.ts")
  writeFileSync(join(directory, "b.ts"), "export const b = 1\n")
  writeFileSync(join(directory, "c.ts"), "export const c = 2\n")
  writeFileSync(join(directory, "d.ts"), "export const d = 2\n")
  return directory
}

const filesIn = (directory: string) => ["a.ts", "b.ts", "c.ts", "d.ts"].map((name) => readFileSync(join(directory, name), "utf8"))

const opening = StackTool.layerTest({
  open: (pr) => Effect.succeed({ number: PrNumber.make(pr.branch.length), url: `https://github.invalid/${pr.branch}` })
})

const latest = Effect.flatMap(ChangeState, (state) => state.views.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption)))

describe("shipping uncommitted work", () => {
  it.effect("moves HEAD onto the top PR's branch with staged, unstaged and untracked files shipped, keeps every file as it was, and the review follows", () => {
    const directory = uncommittedWork()
    const layer = ChangeState.layer({ baseRef: "main" }).pipe(
      Layer.provide([Git.layerAt(directory), Store.layerMemory, opening])
    )
    return Effect.gen(function*() {
      const state = yield* ChangeState
      const view = yield* latest
      const change = { branch: "feature", base: "main", head: view.head }
      const [a, b, c] = view.chunks
      for (const chunk of [a!, b!, c!]) yield* state.approve({ change, chunk: chunk.id, hash: chunk.hash })
      const before = filesIn(directory)
      yield* state.openPr({
        change,
        id: ShipId.make("ship-1"),
        chunks: [a!.id, b!.id, c!.id],
        settings: { tool: "git", branchTemplate: BranchTemplate.make("LIN-1-{chunk}") }
      })
      const after = yield* latest

      assert.deepStrictEqual(filesIn(directory), before)
      assert.strictEqual(git(directory, "symbolic-ref", "HEAD").trim(), "refs/heads/LIN-1-file-c-ts")
      assert.strictEqual(git(directory, "status", "--porcelain"), " M d.ts\n")
      assert.deepStrictEqual(
        [after.branch, after.progress, after.chunks.length, after.prs.map((pr) => pr.head)],
        ["LIN-1-file-c-ts", { approved: 3, total: 4 }, 4, ["LIN-1-file-a-ts", "LIN-1-file-b-ts", "LIN-1-file-c-ts"]]
      )
    }).pipe(Effect.provide(layer))
  }, 30_000)
})
