import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { FileDiff } from "../domain/diff"
import { ChunkId, CommitSha, FilePath } from "../domain/ids"
import { chunkHash, type Stack } from "../domain/stack"
import { Git, MergeConflict } from "../services/git/Git"
import { buildLevel } from "./slices"

let repo = ""

const git = (...args: ReadonlyArray<string>) => {
  const result = Bun.spawnSync(
    ["git", "-c", "user.name=test", "-c", "user.email=test@stackdiff.invalid", "-c", "commit.gpgsign=false", ...args],
    { cwd: repo }
  )
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`)
  return result.stdout.toString().trim()
}

const writer = (lines: ReadonlyArray<string>) => writeFileSync(join(repo, "writer.ts"), `${lines.join("\n")}\n`)
const baseWriter = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`)

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "stackdiff-slices-"))
  git("init", "--quiet", "--initial-branch", "main")
  writer(baseWriter)
  writeFileSync(join(repo, "legacy.ts"), "export const legacy = 1\n")
  writeFileSync(join(repo, "notes.md"), "notes\n")
  git("add", "--all")
  git("commit", "--quiet", "--message", "start")
  git("switch", "--quiet", "--create", "feature")
  writer(["LINE 1", ...baseWriter.slice(1, 19), "LINE 20"])
  writeFileSync(join(repo, "batch.ts"), "export const batch = []\n")
  git("rm", "--quiet", "legacy.ts")
  git("add", "--all")
  git("commit", "--quiet", "--message", "change")
  writeFileSync(join(repo, "notes.md"), "a dirty working tree\n")
  writeFileSync(join(repo, "staged.ts"), "staged\n")
  git("add", "staged.ts")
})

afterAll(() => rmSync(repo, { recursive: true, force: true }))

const id = ChunkId.make

const stackOf = (diff: ReadonlyArray<FileDiff>): Stack => {
  const writerFile = diff.find((file) => file.path === "writer.ts")!
  const top: ReadonlyArray<FileDiff> = [{ ...writerFile, hunks: writerFile.hunks.slice(0, 1) }]
  const rest: ReadonlyArray<FileDiff> = [
    { ...writerFile, hunks: writerFile.hunks.slice(1) },
    ...diff.filter((file) => file.path !== "writer.ts")
  ]
  const chunk = (name: string, files: ReadonlyArray<FileDiff>) => ({
    id: id(name),
    hash: chunkHash(files),
    title: name,
    summary: null,
    dependsOn: [],
    files
  })
  return { chunks: [chunk("top", top), chunk("rest", rest)] }
}

const userState = () => [git("rev-parse", "HEAD"), git("status", "--porcelain"), git("diff", "--cached", "--stat")]

const slice = Effect.gen(function*() {
  const g = yield* Git
  const head = yield* g.head
  const base = yield* g.mergeBase("main")
  const diff = yield* g.diff({ from: base, to: head, whitespace: "show" })
  return { stack: stackOf(diff.files), base, head }
})

const commitOn = Effect.fnUntraced(function*(parent: CommitSha, path: string, text: string) {
  const g = yield* Git
  const tree = yield* g.writeTree(parent, [{ path: FilePath.make(path), entry: { mode: "100644", blob: yield* g.writeBlob(text) } }])
  return yield* g.commitTree({ tree, parents: [parent], message: `Someone else's ${path}` })
})

describe("buildLevel (R10: ships base + the ticked chunks without touching your branch)", () => {
  it.effect("each level is one commit on the level below, holding exactly its chunk's lines on top", () =>
    Effect.gen(function*() {
      const { stack, base, head } = yield* slice
      const before = userState()

      const first = yield* buildLevel({ stack, base, head, below: [], chunk: id("top"), parent: base, message: "Top\n\nOnly the top" })
      const second = yield* buildLevel({ stack, base, head, below: [id("top")], chunk: id("rest"), parent: first, message: "Rest" })

      assert.deepStrictEqual(
        [
          git("show", `${first}:writer.ts`),
          git("ls-tree", "--name-only", first),
          git("log", "--format=%P %s", "-1", first),
          git("diff", "--stat", second, head),
          git("log", "--format=%P", "-1", second)
        ],
        [["LINE 1", ...baseWriter.slice(1)].join("\n"), "legacy.ts\nnotes.md\nwriter.ts", `${base} Top`, "", first]
      )
      assert.deepStrictEqual(userState(), before)
    }).pipe(Effect.provide(Git.layerAt(repo))), 30_000)

  it.effect("on a main that merged the level below and moved on, a level keeps main's changes and adds only its chunk (S-22)", () =>
    Effect.gen(function*() {
      const g = yield* Git
      const { stack, base, head } = yield* slice
      const lower = yield* buildLevel({ stack, base, head, below: [], chunk: id("top"), parent: base, message: "Top" })
      const upper = yield* buildLevel({ stack, base, head, below: [id("top")], chunk: id("rest"), parent: lower, message: "Rest" })
      const squashed = yield* g.commitTree({ tree: yield* g.treeOf(lower), parents: [base], message: "Squashed top" })
      const mainMoved = yield* commitOn(squashed, "other.ts", "other\n")

      const restacked = yield* buildLevel({ stack, base, head, below: [id("top")], chunk: id("rest"), parent: mainMoved, message: "Rest" })

      assert.deepStrictEqual(
        [git("diff", "--name-status", mainMoved, restacked), git("log", "--format=%P", "-1", restacked)],
        [git("diff", "--name-status", lower, upper), mainMoved]
      )
    }).pipe(Effect.provide(Git.layerAt(repo))), 30_000)

  it.effect("fails with the paths when the chunk's lines conflict with the commit below", () =>
    Effect.gen(function*() {
      const { stack, base, head } = yield* slice
      const theirs = yield* commitOn(base, "writer.ts", `${["line 1 by someone else", ...baseWriter.slice(1)].join("\n")}\n`)

      const conflict = yield* Effect.flip(
        buildLevel({ stack, base, head, below: [], chunk: id("top"), parent: theirs, message: "Top" })
      )

      assert.deepStrictEqual(conflict, new MergeConflict({ paths: [FilePath.make("writer.ts")] }))
    }).pipe(Effect.provide(Git.layerAt(repo))), 30_000)
})
