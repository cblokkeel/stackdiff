import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { LineRange } from "../domain/comments"
import { CommentId, type CommitSha, FilePath, PrNumber, PushId, ShipId } from "../domain/ids"
import type { ChangeView } from "../domain/view"
import { BranchTemplate, defaultShipSettings, PrActionFailed } from "../domain/ship"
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
        settings: { ...defaultShipSettings, tool: "git", branchTemplate: BranchTemplate.make("LIN-1-{chunk}") }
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

describe("serving a chunk's files", () => {
  it.effect("sends each file's whole text at both ends, so the diff can highlight lines above a hunk", () => {
    const directory = uncommittedWork()
    const layer = ChangeState.layer({ baseRef: "main" }).pipe(Layer.provide([Git.layerAt(directory), Store.layerMemory, opening]))
    return Effect.gen(function*() {
      const state = yield* ChangeState
      const view = yield* latest
      const textsOf = (index: number) =>
        state.chunkFiles(view.chunks[index]!.hash, { head: view.head, whitespace: "show" }).pipe(
          Effect.map((files) => files.map(({ file, oldText, newText }) => [file.path, oldText, newText]))
        )

      assert.deepStrictEqual([yield* textsOf(0), yield* textsOf(1)], [
        [["a.ts", "export const a = 1\n", "export const a = 2\n"]],
        [["b.ts", "", "export const b = 1\n"]]
      ])
    }).pipe(Effect.provide(layer))
  }, 30_000)
})

const indentedWork = () => {
  const directory = mkdtempSync(join(tmpdir(), "stackdiff-whitespace-"))
  directories.push(directory)
  git(directory, "init", "--quiet", "--initial-branch", "main")
  writeFileSync(join(directory, "a.ts"), "export const a = {\n  one: 1\n}\n")
  writeFileSync(join(directory, "config.yaml"), "a:\n  one: 1\n")
  git(directory, "add", "--all")
  git(directory, "commit", "--quiet", "--message", "start")
  git(directory, "switch", "--quiet", "--create", "feature")
  writeFileSync(join(directory, "a.ts"), "export const a = {\n  one: 1,\n  two: 2\n}\n")
  writeFileSync(join(directory, "config.yaml"), "a:\n  one: 1\n  two: 2\n")
  return directory
}

const reviewsOf = (view: ChangeView) => view.chunks.map((chunk) => [chunk.title, chunk.review._tag])

const viewAfter = (head: CommitSha) =>
  Effect.flatMap(ChangeState, (state) =>
    state.views.pipe(Stream.filter((view) => view.head !== head), Stream.runHead, Effect.flatMap(Effect.fromOption)))

const edit = Effect.fnUntraced(function*(directory: string, files: Record<string, string>) {
  const before = yield* latest
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text)
  return yield* viewAfter(before.head)
})

describe("carrying an approval over a whitespace-only edit", () => {
  it.live("keeps a re-indented chunk approved while whitespace is hidden, but not a YAML chunk, nor any chunk once whitespace is shown, and adds nothing on restart", () => {
    const directory = indentedWork()
    const serving = ChangeState.layer({ baseRef: "main" })
    return Effect.gen(function*() {
      const store = yield* Store
      const approvals = Effect.map(store.facts({ branch: "feature", base: "main" }), (facts) => facts.approvals)

      const reindented = yield* Effect.gen(function*() {
        const state = yield* ChangeState
        const view = yield* latest
        const change = { branch: "feature", base: "main", head: view.head }
        for (const chunk of view.chunks) yield* state.approve({ change, chunk: chunk.id, hash: chunk.hash })
        return yield* edit(directory, {
          "a.ts": "export const a = {\n    one: 1,\n    two: 2\n}\n",
          "config.yaml": "a:\n    one: 1\n    two: 2\n"
        })
      }).pipe(Effect.provide(serving))
      const carried = yield* approvals

      const restarted = yield* latest.pipe(Effect.provide(serving))
      const afterRestart = yield* approvals

      const shown = yield* Effect.gen(function*() {
        const state = yield* ChangeState
        yield* state.setDiffSettings({ layout: "unified", whitespace: "show" })
        return yield* edit(directory, { "a.ts": "export const a = {\n  one: 1,\n  two: 2\n}\n" })
      }).pipe(Effect.provide(serving))

      assert.deepStrictEqual(reviewsOf(reindented), [["a.ts", "Approved"], ["config.yaml", "Changed"]])
      assert.deepStrictEqual(reindented.chunks[1]?.review, {
        _tag: "Changed",
        since: carried.find((approval) => approval.chunk === "file:config.yaml")!.head,
        interdiff: { adds: 0, dels: 0 }
      })
      assert.deepStrictEqual(carried.map((approval) => [approval.chunk, approval.head === reindented.head]), [
        ["file:a.ts", true],
        ["file:config.yaml", false]
      ])
      assert.deepStrictEqual([reviewsOf(restarted), afterRestart], [reviewsOf(reindented), carried])
      assert.deepStrictEqual(reviewsOf(shown), [["a.ts", "Changed"], ["config.yaml", "Changed"]])
      assert.deepStrictEqual(shown.chunks[0]?.review, { _tag: "Changed", since: reindented.head, interdiff: { adds: 2, dels: 2 } })
    }).pipe(Effect.provide([Git.layerAt(directory), Store.layerMemory, opening]))
  }, 30_000)
})

const numberedLines = (count: number, changed: number) =>
  Array.from({ length: count }, (_, index) => index + 1 === changed ? "changed" : `line ${index + 1}`).join("\n") + "\n"

const longFileChanged = () => {
  const directory = mkdtempSync(join(tmpdir(), "stackdiff-hidden-"))
  directories.push(directory)
  git(directory, "init", "--quiet", "--initial-branch", "main")
  writeFileSync(join(directory, "long.ts"), numberedLines(30, 0))
  git(directory, "add", "--all")
  git(directory, "commit", "--quiet", "--message", "start")
  git(directory, "switch", "--quiet", "--create", "feature")
  writeFileSync(join(directory, "long.ts"), numberedLines(30, 25))
  return directory
}

describe("commenting on hidden lines", () => {
  it.effect("quotes lines outside the chunk's hunks from the file, keeps the comment in its chunk, and refuses lines past the end", () => {
    const directory = longFileChanged()
    const layer = ChangeState.layer({ baseRef: "main" }).pipe(Layer.provide([Git.layerAt(directory), Store.layerMemory, opening]))
    return Effect.gen(function*() {
      const state = yield* ChangeState
      const view = yield* latest
      const chunk = view.chunks[0]!.id
      const path = FilePath.make("long.ts")
      const write = (id: string, range: LineRange) =>
        state.comment({
          change: { branch: "feature", base: "main", head: view.head },
          id: CommentId.make(id),
          chunk,
          path,
          range,
          body: "Why keep this?"
        })
      yield* write("c-top", { side: "new", start: 2, end: 3 })
      yield* write("c-old", { side: "old", start: 10, end: 10 })
      const pastTheEnd = yield* Effect.flip(write("c-far", { side: "new", start: 30, end: 31 }))
      const comments = (yield* latest).comments

      assert.deepStrictEqual(comments.map((comment) => [comment.lines, comment.state]), [
        [["line 2", "line 3"], { _tag: "Open", place: { chunk, path, range: { side: "new", start: 2, end: 3 } } }],
        [["line 10"], { _tag: "Open", place: { chunk, path, range: { side: "old", start: 10, end: 10 } } }]
      ])
      assert.strictEqual(pastTheEnd._tag, "RangeNotInChunk")
    }).pipe(Effect.provide(layer))
  }, 30_000)
})

const fakeGh = `#!/bin/bash
case "$1 $2" in
  "pr create")
    next=$(cat "$FAKE_DIR/next" 2>/dev/null || echo 1290)
    echo $(( next + 1 )) > "$FAKE_DIR/next"
    echo "https://github.invalid/acme/frames/pull/$next" ;;
  "pr list") echo "[]" ;;
  "pr view")
    state=$(cat "$FAKE_DIR/state-$3" 2>/dev/null || echo OPEN)
    echo "{\\"number\\":$3,\\"state\\":\\"$state\\",\\"isDraft\\":true,\\"reviewDecision\\":\\"\\",\\"comments\\":[],\\"reviews\\":[]}" ;;
  "pr edit") echo "$*" >> "$FAKE_DIR/edits" ;;
esac
`

describe("pushing and restacking shipped PRs: one commit each", () => {
  const savedPath = process.env.PATH
  let fake = ""

  beforeAll(() => {
    const bin = mkdtempSync(join(tmpdir(), "stackdiff-bin-"))
    directories.push(bin)
    writeFileSync(join(bin, "gh"), fakeGh)
    chmodSync(join(bin, "gh"), 0o755)
    fake = join(bin, "state")
    process.env.PATH = `${bin}:${savedPath}`
    process.env.FAKE_DIR = fake
  })

  afterAll(() => {
    process.env.PATH = savedPath
  })

  const shippedWork = () => {
    rmSync(fake, { recursive: true, force: true })
    mkdirSync(fake)
    const directory = uncommittedWork()
    const origin = mkdtempSync(join(tmpdir(), "stackdiff-origin-"))
    directories.push(origin)
    git(origin, "init", "--quiet", "--bare")
    git(directory, "remote", "add", "origin", origin)
    git(directory, "push", "--quiet", "origin", "main")
    git(directory, "fetch", "--quiet", "origin")
    return { directory, origin }
  }

  const layerAt = (directory: string) =>
    ChangeState.layer({ baseRef: "origin/main" }).pipe(
      Layer.provide(StackTool.layer.pipe(Layer.provideMerge([Git.layerAt(directory), Store.layerMemory])))
    )

  const branches = ["LIN-1-file-a-ts", "LIN-1-file-b-ts", "LIN-1-file-c-ts"]

  const shipThree = Effect.gen(function*() {
    const state = yield* ChangeState
    const view = yield* latest
    const change = { branch: "feature", base: "origin/main", head: view.head }
    const [a, b, c] = view.chunks
    for (const chunk of [a!, b!, c!]) yield* state.approve({ change, chunk: chunk.id, hash: chunk.hash })
    yield* state.openPr({
      change,
      id: ShipId.make("ship-1"),
      chunks: [a!.id, b!.id, c!.id],
      settings: { ...defaultShipSettings, tool: "git", branchTemplate: BranchTemplate.make("LIN-1-{chunk}") }
    })
  })

  const viewAfter = (head: CommitSha) =>
    Effect.flatMap(ChangeState, (state) =>
      state.views.pipe(Stream.filter((view) => view.head !== head), Stream.runHead, Effect.flatMap(Effect.fromOption)))

  const editA = Effect.fnUntraced(function*(directory: string) {
    const before = yield* latest
    writeFileSync(join(directory, "a.ts"), "export const a = 3\n")
    const view = yield* viewAfter(before.head)
    const a = view.chunks.find((chunk) => chunk.id === "file:a.ts")!
    yield* Effect.flatMap(ChangeState, (state) =>
      state.approve({ change: { branch: view.branch, base: "origin/main", head: view.head }, chunk: a.id, hash: a.hash }))
    return yield* latest
  })

  const onOrigin = (origin: string, branch: string) => git(origin, "rev-parse", `refs/heads/${branch}`).trim()

  const oneCommitOn = (origin: string, chain: ReadonlyArray<string>) =>
    chain.slice(1).map((branch, index) => {
      const below = onOrigin(origin, chain[index]!)
      const tip = onOrigin(origin, branch)
      return [git(origin, "rev-list", "--count", `${below}..${tip}`).trim(), git(origin, "rev-parse", `${tip}^`).trim() === below]
    })

  it.live("Push after a shipped chunk changed: every PR is one commit on the one below, HEAD stays on top and git status still shows only the work left", () => {
    const { directory, origin } = shippedWork()
    return Effect.gen(function*() {
      const state = yield* ChangeState
      yield* shipThree
      const view = yield* editA(directory)
      const before = filesIn(directory)
      yield* state.pushPr(PrNumber.make(1290), { change: { branch: view.branch, base: "origin/main", head: view.head }, id: PushId.make("push-1") })
      const after = yield* latest

      assert.deepStrictEqual(filesIn(directory), before)
      assert.deepStrictEqual(oneCommitOn(origin, ["main", ...branches]), [["1", true], ["1", true], ["1", true]])
      assert.strictEqual(git(origin, "show", `refs/heads/${branches[0]}:a.ts`), "export const a = 3\n")
      assert.deepStrictEqual(branches.map((branch) => git(directory, "rev-parse", branch).trim()), branches.map((branch) => onOrigin(origin, branch)))
      assert.strictEqual(git(directory, "symbolic-ref", "HEAD").trim(), "refs/heads/LIN-1-file-c-ts")
      assert.strictEqual(git(directory, "status", "--porcelain"), " M d.ts\n")
      assert.deepStrictEqual(after.prs.map((pr) => pr.next._tag), ["None", "None", "None"])
    }).pipe(Effect.provide(layerAt(directory)))
  }, 60_000)

  it.live("someone pushed to a PR on GitHub: Push refuses and moves no branch, here or on origin", () => {
    const { directory, origin } = shippedWork()
    return Effect.gen(function*() {
      const state = yield* ChangeState
      yield* shipThree
      const view = yield* editA(directory)
      const theirs = git(directory, "commit-tree", `${onOrigin(origin, branches[1]!)}^{tree}`, "-p", onOrigin(origin, branches[1]!), "-m", "theirs").trim()
      git(directory, "push", "--quiet", "origin", `${theirs}:refs/heads/${branches[1]}`)
      const onOriginBefore = branches.map((branch) => onOrigin(origin, branch))
      const localBefore = branches.map((branch) => git(directory, "rev-parse", branch).trim())
      const failure = yield* Effect.flip(
        state.pushPr(PrNumber.make(1290), { change: { branch: view.branch, base: "origin/main", head: view.head }, id: PushId.make("push-1") })
      )

      assert.deepStrictEqual(
        failure,
        new PrActionFailed({ action: "push", reason: "LIN-1-file-b-ts changed on GitHub since stackdiff last pushed: nothing was pushed" })
      )
      assert.deepStrictEqual(branches.map((branch) => onOrigin(origin, branch)), onOriginBefore)
      assert.deepStrictEqual(branches.map((branch) => git(directory, "rev-parse", branch).trim()), localBefore)
      assert.deepStrictEqual((yield* latest).prs.map((pr) => pr.next._tag), ["Push", "None", "None"])
    }).pipe(Effect.provide(layerAt(directory)))
  }, 60_000)

  it.live("#1290 merged into main: Restack puts #1291 and #1292 on main, one commit each, without a pull", () => {
    const { directory, origin } = shippedWork()
    return Effect.gen(function*() {
      const state = yield* ChangeState
      yield* shipThree
      const squashed = git(directory, "commit-tree", `${onOrigin(origin, branches[0]!)}^{tree}`, "-p", onOrigin(origin, "main"), "-m", "a (#1290)").trim()
      git(directory, "push", "--quiet", "origin", `${squashed}:refs/heads/main`)
      writeFileSync(join(fake, "state-1290"), "MERGED")
      yield* state.refreshPrs
      const view = yield* latest
      const before = filesIn(directory)
      yield* state.retargetPr(PrNumber.make(1291), { change: { branch: view.branch, base: "origin/main", head: view.head }, id: PushId.make("restack-1") })
      const after = yield* latest

      assert.deepStrictEqual(filesIn(directory), before)
      assert.deepStrictEqual(oneCommitOn(origin, ["main", ...branches.slice(1)]), [["1", true], ["1", true]])
      assert.strictEqual(git(directory, "status", "--porcelain"), " M d.ts\n")
      assert.strictEqual(readFileSync(join(fake, "edits"), "utf8"), "pr edit 1291 --base main\n")
      assert.deepStrictEqual(
        [after.base.sha, after.chunks.map((chunk) => chunk.id), after.prs.map((pr) => pr.next._tag)],
        [squashed, ["file:b.ts", "file:c.ts", "file:d.ts"], ["None", "None", "None"]]
      )
    }).pipe(Effect.provide(layerAt(directory)))
  }, 60_000)

  it.live("main has changes your files don't: Restack asks for a pull first and pushes nothing", () => {
    const { directory, origin } = shippedWork()
    return Effect.gen(function*() {
      const state = yield* ChangeState
      yield* shipThree
      const squashed = git(directory, "commit-tree", `${onOrigin(origin, branches[0]!)}^{tree}`, "-p", onOrigin(origin, "main"), "-m", "a (#1290)").trim()
      git(directory, "push", "--quiet", "origin", `${squashed}:refs/heads/main`)
      const elsewhere = join(directory, "..", `${directory.split("/").at(-1)}-other`)
      directories.push(elsewhere)
      git(directory, "worktree", "add", "--quiet", "--detach", elsewhere, squashed)
      writeFileSync(join(elsewhere, "other.ts"), "other\n")
      git(elsewhere, "add", "other.ts")
      git(elsewhere, "commit", "--quiet", "--message", "someone else's")
      git(elsewhere, "push", "--quiet", "origin", "HEAD:refs/heads/main")
      writeFileSync(join(fake, "state-1290"), "MERGED")
      yield* state.refreshPrs
      const view = yield* latest
      const onOriginBefore = branches.map((branch) => onOrigin(origin, branch))
      const failure = yield* Effect.flip(
        state.retargetPr(PrNumber.make(1291), { change: { branch: view.branch, base: "origin/main", head: view.head }, id: PushId.make("restack-1") })
      )

      assert.deepStrictEqual(
        failure,
        new PrActionFailed({ action: "retarget", reason: "main has changes your files don't: run git pull origin main, then Restack" })
      )
      assert.deepStrictEqual(branches.map((branch) => onOrigin(origin, branch)), onOriginBefore)
    }).pipe(Effect.provide(layerAt(directory)))
  }, 60_000)
})
