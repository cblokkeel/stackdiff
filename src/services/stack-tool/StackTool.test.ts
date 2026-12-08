import { BunServices } from "@effect/platform-bun"
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { FileDiff } from "../../domain/diff"
import { ChunkId, CommitSha, FilePath, PrNumber } from "../../domain/ids"
import { chunkHash, type Stack } from "../../domain/stack"
import { buildSlice, keepingWhatLanded, restackOnto } from "../../server/slices"
import { Git } from "../git/Git"
import { Store } from "../store/Store"
import { StackTool } from "./StackTool"

const fakeGh = `#!/bin/bash
printf '%s\\0' gh "$@" >> "$FAKE_DIR/calls"; printf '\\n' >> "$FAKE_DIR/calls"
if [ -f "$FAKE_DIR/gh-fails" ]; then cat "$FAKE_DIR/gh-fails" >&2; exit 1; fi
case "$1 $2" in
  "pr create")
    next=$(( $(cat "$FAKE_DIR/next" 2>/dev/null || echo 1290) ))
    echo $(( next + 1 )) > "$FAKE_DIR/next"
    echo "{\\"number\\":$next,\\"url\\":\\"https://github.invalid/acme/frames/pull/$next\\"}" > "$FAKE_DIR/head-$5"
    echo "https://github.invalid/acme/frames/pull/$next" ;;
  "pr list")
    if [ -f "$FAKE_DIR/head-$4" ]; then echo "[$(cat "$FAKE_DIR/head-$4")]"; else echo "[]"; fi ;;
  "pr view") cat "$FAKE_DIR/pr-$3.json" ;;
  "extension list") cat "$FAKE_DIR/extensions" 2>/dev/null ;;
esac
`

const fakeGt = `#!/bin/bash
printf '%s\\0' gt "$@" >> "$FAKE_DIR/calls"; printf '\\n' >> "$FAKE_DIR/calls"
if [ "$1" = "submit" ]; then
  echo "{\\"number\\":1290,\\"url\\":\\"https://github.invalid/acme/frames/pull/1290\\"}" > "$FAKE_DIR/head-$3"
fi
`

let root = ""
let repo = ""
let origin = ""
let fake = ""
const savedPath = process.env.PATH

const run = (cwd: string, command: string, ...args: ReadonlyArray<string>) => {
  const result = Bun.spawnSync([command, ...args], { cwd, env: process.env })
  if (result.exitCode !== 0) throw new Error(`${command} ${args.join(" ")}: ${result.stderr.toString()}`)
  return result.stdout.toString().trim()
}

const git = (...args: ReadonlyArray<string>) =>
  run(repo, "git", "-c", "user.name=test", "-c", "user.email=test@stackdiff.invalid", "-c", "commit.gpgsign=false", ...args)

const calls = () =>
  existsSync(join(fake, "calls"))
    ? readFileSync(join(fake, "calls"), "utf8").split("\n").filter((line) => line !== "").map((line) => line.split("\0").slice(0, -1))
    : []

const reset = () => {
  rmSync(fake, { recursive: true, force: true })
  mkdirSync(fake)
  rmSync(join(repo, ".git", "gh-stack"), { force: true })
  rmSync(join(repo, ".git", ".graphite_repo_config"), { force: true })
}

const writer = (lines: ReadonlyArray<string>) => writeFileSync(join(repo, "writer.ts"), `${lines.join("\n")}\n`)
const baseWriter = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`)

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "stackdiff-ship-"))
  repo = join(root, "repo")
  origin = join(root, "origin.git")
  fake = join(root, "fake")
  const bin = join(root, "bin")
  mkdirSync(repo)
  mkdirSync(bin)
  writeFileSync(join(bin, "gh"), fakeGh)
  writeFileSync(join(bin, "gt"), fakeGt)
  chmodSync(join(bin, "gh"), 0o755)
  chmodSync(join(bin, "gt"), 0o755)
  process.env.PATH = `${bin}:${savedPath}`
  process.env.FAKE_DIR = fake
  run(root, "git", "init", "--quiet", "--bare", origin)
  git("init", "--quiet", "--initial-branch", "main")
  writer(baseWriter)
  writeFileSync(join(repo, "legacy.ts"), "export const legacy = 1\n")
  writeFileSync(join(repo, "notes.md"), "notes\n")
  git("add", "--all")
  git("commit", "--quiet", "--message", "start")
  git("remote", "add", "origin", origin)
  git("push", "--quiet", "origin", "main")
  git("switch", "--quiet", "--create", "feature")
  writer(["LINE 1", ...baseWriter.slice(1, 19), "LINE 20"])
  writeFileSync(join(repo, "batch.ts"), "export const batch = []\n")
  git("rm", "--quiet", "legacy.ts")
  git("add", "--all")
  git("commit", "--quiet", "--message", "change")
  writeFileSync(join(repo, "notes.md"), "a dirty working tree\n")
  writeFileSync(join(repo, "staged.ts"), "staged\n")
  git("add", "staged.ts")
  reset()
})

afterAll(() => {
  process.env.PATH = savedPath
  rmSync(root, { recursive: true, force: true })
})

const services = () => {
  const gitLayer = Git.layerAt(repo)
  const store = Store.layerMemory
  return Layer.mergeAll(
    StackTool.layer.pipe(Layer.provide([gitLayer, store])),
    gitLayer,
    store,
    BunServices.layer
  )
}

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
    }).pipe(Effect.provide(services())), 30_000)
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
    }).pipe(Effect.provide(services())), 30_000)
})

const pr = {
  branch: "feature-1",
  onto: "main",
  trunk: "main",
  title: "Queue frames",
  body: "Ships 1 of the 2 chunks.",
  below: []
}

const headCommit = () => CommitSha.make(git("rev-parse", "HEAD"))
const baseCommit = () => CommitSha.make(git("rev-parse", "main"))
const onOrigin = (branch: string) => run(origin, "git", "rev-parse", `refs/heads/${branch}`)
const deleteOnOrigin = (branch: string) => run(origin, "git", "update-ref", "-d", `refs/heads/${branch}`)

describe("StackTool with git + gh", () => {
  it.effect("opens a draft PR: pushes the commit to a new branch, gh pr create --base the lower branch", () =>
    Effect.gen(function*() {
      reset()
      const tool = yield* StackTool
      const opened = yield* tool.open({ ...pr, commit: headCommit() })

      assert.deepStrictEqual(
        [yield* tool.tool, opened, onOrigin("feature-1"), calls()],
        ["git", { number: PrNumber.make(1290), url: "https://github.invalid/acme/frames/pull/1290" }, headCommit(), [
          ["gh", "pr", "list", "--head", "feature-1", "--state", "open", "--json", "number,url"],
          ["gh", "pr", "create", "--draft", "--head", "feature-1", "--base", "main", "--title", "Queue frames", "--body", pr.body]
        ]]
      )
      deleteOnOrigin("feature-1")
    }).pipe(Effect.provide(services())), 30_000)

  it.effect("refuses to open over a branch on origin that holds other commits, and gh never runs", () =>
    Effect.gen(function*() {
      reset()
      const other = git("commit-tree", "HEAD^{tree}", "-p", "main", "-m", "someone else's")
      git("push", "--quiet", "origin", `${other}:refs/heads/feature-1`)
      const failure = yield* Effect.flip((yield* StackTool).open({ ...pr, commit: headCommit() }))

      assert.deepStrictEqual([failure.action, failure.reason.includes("rejected"), calls()], ["open", true, []])
      deleteOnOrigin("feature-1")
    }).pipe(Effect.provide(services())), 30_000)

  it.effect("a retried open finishes a PR that failed halfway, and never opens it twice", () =>
    Effect.gen(function*() {
      reset()
      const tool = yield* StackTool
      writeFileSync(join(fake, "gh-fails"), "error connecting to api.github.com\n")
      const halfway = yield* Effect.flip(tool.open({ ...pr, commit: headCommit() }))
      rmSync(join(fake, "gh-fails"))
      const finished = yield* tool.open({ ...pr, commit: headCommit() })
      const again = yield* tool.open({ ...pr, commit: headCommit() })

      assert.deepStrictEqual(
        [halfway.reason, onOrigin("feature-1"), finished, again, calls().filter((call) => call[2] === "create").length],
        ["error connecting to api.github.com", headCommit(), again, finished, 1]
      )
      deleteOnOrigin("feature-1")
    }).pipe(Effect.provide(services())), 30_000)

  it.effect("pushes with a lease on what it pushed last, and retargets with gh pr edit", () =>
    Effect.gen(function*() {
      reset()
      git("push", "--quiet", "origin", "main:refs/heads/feature-2")
      const tool = yield* StackTool
      const stale = yield* Effect.flip(tool.push({ branch: "feature-2", commit: headCommit(), lease: headCommit() }))
      yield* tool.push({ branch: "feature-2", commit: headCommit(), lease: baseCommit() })
      yield* tool.retarget({ number: PrNumber.make(1291), branch: "feature-2", commit: headCommit(), lease: headCommit(), onto: "main" })

      assert.deepStrictEqual([stale.action, onOrigin("feature-2"), calls()], ["push", headCommit(), [
        ["gh", "pr", "edit", "1291", "--base", "main"]
      ]])
      deleteOnOrigin("feature-2")
    }).pipe(Effect.provide(services())), 30_000)

  it.effect("reads the PR status with gh pr view and fails with gh's reason when GitHub is unreachable", () =>
    Effect.gen(function*() {
      reset()
      writeFileSync(join(fake, "pr-1290.json"), JSON.stringify({
        number: 1290,
        state: "OPEN",
        isDraft: false,
        reviewDecision: "CHANGES_REQUESTED",
        comments: [{}, {}],
        reviews: [{ state: "CHANGES_REQUESTED" }, { state: "APPROVED" }],
        baseRefName: "main"
      }))
      const tool = yield* StackTool
      const status = yield* tool.status([PrNumber.make(1290)])
      writeFileSync(join(fake, "gh-fails"), "error connecting to api.github.com\n")
      const unreachable = yield* Effect.flip(tool.status([PrNumber.make(1290)]))

      assert.deepStrictEqual([status, unreachable.reason], [[{
        number: PrNumber.make(1290),
        state: "open",
        draft: false,
        decision: "changes_requested",
        comments: 3,
        base: "main"
      }], "error connecting to api.github.com"])
    }).pipe(Effect.provide(services())), 30_000)
})

describe("StackTool with gh stack", () => {
  it.effect("is picked when the extension is installed and the repo has gh-stack metadata; links a PR to the ones below it", () =>
    Effect.gen(function*() {
      reset()
      writeFileSync(join(repo, ".git", "gh-stack"), "{}")
      writeFileSync(join(fake, "extensions"), "gh stack\tgithub/gh-stack\tv1.0.0\n")
      const tool = yield* StackTool
      const picked = yield* tool.tool
      yield* tool.open({ ...pr, commit: baseCommit() })
      yield* tool.open({ ...pr, branch: "feature-2", onto: "feature-1", below: [PrNumber.make(1290)], commit: headCommit() })

      assert.deepStrictEqual([picked, calls().filter((call) => call[2] !== "list")], ["gh-stack", [
        ["gh", "pr", "create", "--draft", "--head", "feature-1", "--base", "main", "--title", "Queue frames", "--body", pr.body],
        ["gh", "pr", "create", "--draft", "--head", "feature-2", "--base", "feature-1", "--title", "Queue frames", "--body", pr.body],
        ["gh", "stack", "link", "--base", "main", "1290", "1291"]
      ]])
      deleteOnOrigin("feature-1")
      deleteOnOrigin("feature-2")
    }).pipe(Effect.provide(services())), 30_000)
})

describe("StackTool with Graphite", () => {
  it.effect("is picked in a Graphite repo; tracks the built branch on its parent and submits it", () =>
    Effect.gen(function*() {
      reset()
      writeFileSync(join(repo, ".git", ".graphite_repo_config"), "{\"trunk\":\"main\"}")
      const tool = yield* StackTool
      const picked = yield* tool.tool
      const opened = yield* tool.open({ ...pr, branch: "feature-g", commit: headCommit() })
      yield* tool.push({ branch: "feature-g", commit: baseCommit(), lease: headCommit() })

      assert.deepStrictEqual([picked, opened.number, git("rev-parse", "refs/heads/feature-g"), calls()], [
        "graphite",
        PrNumber.make(1290),
        baseCommit(),
        [
          ["gt", "track", "feature-g", "--parent", "main", "--no-interactive"],
          ["gt", "submit", "--branch", "feature-g", "--no-interactive", "--no-edit", "--no-ai", "--draft"],
          ["gh", "pr", "list", "--head", "feature-g", "--state", "open", "--json", "number,url"],
          ["gh", "pr", "edit", "1290", "--title", "Queue frames", "--body", pr.body],
          ["gt", "submit", "--branch", "feature-g", "--no-interactive", "--no-edit", "--no-ai", "--update-only"]
        ]
      ])
      git("branch", "--quiet", "-D", "feature-g")
    }).pipe(Effect.provide(services())), 30_000)

  it.effect("the setting overrides detection", () =>
    Effect.gen(function*() {
      reset()
      writeFileSync(join(repo, ".git", ".graphite_repo_config"), "{\"trunk\":\"main\"}")
      yield* (yield* Store).setStackTool("git")

      assert.strictEqual(yield* (yield* StackTool).tool, "git")
    }).pipe(Effect.provide(services())), 30_000)
})
