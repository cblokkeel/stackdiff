import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { FileDiff } from "../domain/diff"
import { ChunkId, CommitSha, FilePath } from "../domain/ids"
import { chunkHash, type Stack } from "../domain/stack"
import { Git } from "../services/git/Git"
import { buildSlice, keepingWhatLanded, restackOnto } from "./slices"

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

describe("buildSlice (R10: ships base + the ticked chunks without touching your branch)", () => {
  it.effect("a slice holds exactly its chunks' lines; the next slice on top holds the rest", () =>
    Effect.gen(function*() {
      const g = yield* Git
      const head = yield* g.head
      const base = yield* g.mergeBase("main")
      const diff = yield* g.diff({ from: base, to: head, whitespace: "show" })
      const stack = stackOf(diff.files)
      const before = userState()

      const first = yield* buildSlice({ stack, chunks: [id("top")], base, head, parents: [base], message: "Top\n\nOnly the top" })
      const second = yield* buildSlice({
        stack,
        chunks: [id("top"), id("rest")],
        base,
        head,
        parents: [first],
        message: "Rest"
      })

      assert.deepStrictEqual(
        [
          git("show", `${first}:writer.ts`),
          git("ls-tree", "--name-only", first),
          git("log", "--format=%P %s", "-1", first),
          git("diff", "--stat", second, head),
          git("rev-parse", `${second}^`)
        ],
        [
          ["LINE 1", ...baseWriter.slice(1)].join("\n"),
          "legacy.ts\nnotes.md\nwriter.ts",
          `${base} Top`,
          "",
          first
        ]
      )
      assert.deepStrictEqual(userState(), before)
    }).pipe(Effect.provide(Git.layerAt(repo))), 30_000)
})

describe("restackOnto and keepingWhatLanded (S-22 then S-21)", () => {
  it.effect("a PR restacked onto a main that moved keeps main's changes when its chunks are pushed again", () =>
    Effect.gen(function*() {
      const g = yield* Git
      const head = yield* g.head
      const base = yield* g.mergeBase("main")
      const diff = yield* g.diff({ from: base, to: head, whitespace: "show" })
      const stack = stackOf(diff.files)
      const lower = yield* buildSlice({ stack, chunks: [id("top")], base, head, parents: [base], message: "Top" })
      const upper = yield* buildSlice({ stack, chunks: [id("top"), id("rest")], base, head, parents: [lower], message: "Rest" })
      const mainAfterMerge = CommitSha.make(git("commit-tree", `${lower}^{tree}`, "-p", base, "-m", "Squashed top"))
      const withOther = yield* g.writeTree(mainAfterMerge, [
        { path: FilePath.make("other.ts"), entry: { mode: "100644", blob: yield* g.writeBlob("other\n") } }
      ])
      const mainMoved = yield* g.commitTree({ tree: withOther, parents: [mainAfterMerge], message: "Someone else's change" })
      const restacked = yield* restackOnto({ below: lower, onto: mainMoved, top: upper, message: "Restack" })
      const fresh = yield* buildSlice({
        stack,
        chunks: [id("top"), id("rest")],
        base,
        head,
        parents: [restacked],
        message: "Update"
      })
      const kept = yield* keepingWhatLanded(fresh, [{ commit: restacked, built: upper }], "Update")

      assert.deepStrictEqual(
        [git("diff", "--name-status", mainMoved, restacked), git("rev-parse", `${kept}^`), git("diff", "--name-status", head, kept)],
        [git("diff", "--name-status", lower, upper), restacked, "A\tother.ts"]
      )
    }).pipe(Effect.provide(Git.layerAt(repo))), 30_000)
})
