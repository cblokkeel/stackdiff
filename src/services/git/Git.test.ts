import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit } from "effect"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll } from "vitest"
import type { Diff } from "../../domain/diff"
import { CommitSha, FilePath } from "../../domain/ids"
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
  return result.stdout.toString().trim()
}

const repoWithFeatureBranch = (mainBranch = "main") => {
  const directory = tempDirectory()
  git(directory, "init", "-q", "-b", mainBranch)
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
      const diff = yield* git.diff({ from: base, to: head, whitespace: "show" })

      assert.notStrictEqual(head, base)
      assert.deepStrictEqual(
        diff.files.map((file) => [file._tag, file.path]),
        [["Added", "batch.ts"], ["Modified", "commit.ts"]]
      )
    }).pipe(Effect.provide(Git.layerAt(directory)))
  })

  it.effect("limits a diff to the given paths", () => {
    const directory = repoWithFeatureBranch()
    return Effect.gen(function*() {
      const git = yield* Git
      const diff = yield* git.diff({
        from: yield* git.mergeBase("main"),
        to: yield* git.head,
        whitespace: "show",
        paths: [FilePath.make("commit.ts")]
      })

      assert.deepStrictEqual(diff.files.map((file) => file.path), ["commit.ts"])
    }).pipe(Effect.provide(Git.layerAt(directory)))
  })

  it.effect("leaves out lines that only change spacing when whitespace is hidden", () => {
    const directory = repoWithFeatureBranch()
    writeFileSync(join(directory, "commit.ts"), "const a  =  1\nconst b = 3\n")
    git(directory, "commit", "-q", "-am", "reformat a")
    return Effect.gen(function*() {
      const git = yield* Git
      const range = { from: yield* git.mergeBase("main"), to: yield* git.head, paths: [FilePath.make("commit.ts")] }
      const changedLines = (diff: Diff) =>
        diff.files.flatMap((file) => file.hunks.flatMap((hunk) => hunk.lines))
          .filter((line) => line.kind !== "context")
          .map((line) => line.text)

      assert.deepStrictEqual(changedLines(yield* git.diff({ ...range, whitespace: "show" })), [
        "const a = 1",
        "const b = 2",
        "const a  =  1",
        "const b = 3"
      ])
      assert.deepStrictEqual(changedLines(yield* git.diff({ ...range, whitespace: "hide" })), [
        "const b = 2",
        "const b = 3"
      ])
    }).pipe(Effect.provide(Git.layerAt(directory)))
  })

  it.effect("remembers diffs and parents between commits, but reads refs again", () => {
    const directory = repoWithFeatureBranch()
    return Effect.gen(function*() {
      const git = yield* Git
      const head = yield* git.head
      const range = { from: yield* git.mergeBase("main"), to: head, whitespace: "show" } as const
      const before = yield* git.diff(range)
      const parents = yield* git.parentsOf(head)
      renameSync(join(directory, ".git"), join(directory, "moved.git"))

      assert.deepStrictEqual([yield* git.diff(range), yield* git.parentsOf(head)], [before, parents])
      assert.isTrue(Exit.isFailure(yield* Effect.exit(git.diff({ ...range, to: CommitSha.make("HEAD") }))))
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

  it.effect("resolves a short sha to a commit of the branch, and refuses an unknown one or one from the base", () => {
    const directory = repoWithFeatureBranch()
    return Effect.gen(function*() {
      const git = yield* Git
      const head = yield* git.head
      const found = yield* git.branchCommit(head.slice(0, 7), "main")
      const missing = yield* Effect.flip(git.branchCommit("0000000", "main"))
      const onBase = yield* Effect.flip(git.branchCommit(yield* git.mergeBase("main"), "main"))

      assert.deepStrictEqual([found, missing._tag, onBase._tag], [head, "NotABranchCommit", "NotABranchCommit"])
    }).pipe(Effect.provide(Git.layerAt(directory)))
  })

  it.effect("reads the current branch, and null when HEAD is detached", () => {
    const directory = repoWithFeatureBranch()
    return Effect.gen(function*() {
      const git = yield* Git
      const onBranch = yield* git.branch
      Bun.spawnSync(["git", "checkout", "-q", "--detach"], { cwd: directory })
      const detached = yield* git.branch

      assert.deepStrictEqual([onBranch, detached], ["feature", null])
    }).pipe(Effect.provide(Git.layerAt(directory)))
  })

  it.effect("picks origin/HEAD's branch as the default base when there is a remote", () => {
    const origin = repoWithFeatureBranch("trunk")
    git(origin, "checkout", "-q", "trunk")
    const directory = tempDirectory()
    git(directory, "clone", "-q", origin, ".")
    return Effect.gen(function*() {
      const git = yield* Git

      assert.strictEqual(yield* git.defaultBase, "origin/trunk")
    }).pipe(Effect.provide(Git.layerAt(directory)))
  })

  it.effect("falls back to main, then master, as the default base", () => {
    const withMain = repoWithFeatureBranch("main")
    const withMaster = repoWithFeatureBranch("master")
    const defaultBase = (directory: string) =>
      Effect.flatMap(Git, (git) => git.defaultBase).pipe(Effect.provide(Git.layerAt(directory)))
    return Effect.gen(function*() {
      assert.deepStrictEqual([yield* defaultBase(withMain), yield* defaultBase(withMaster)], ["main", "master"])
    })
  })

  it.effect("fails with NoBaseBranch when there is no main or master", () => {
    const directory = repoWithFeatureBranch("trunk")
    return Effect.gen(function*() {
      const git = yield* Git
      const error = yield* Effect.flip(git.defaultBase)

      assert.strictEqual(error._tag, "NoBaseBranch")
    }).pipe(Effect.provide(Git.layerAt(directory)))
  })

  it.effect("finds the worktree root from a subdirectory", () => {
    const directory = repoWithFeatureBranch()
    const subdirectory = join(directory, "nested")
    mkdirSync(subdirectory)
    return Effect.gen(function*() {
      const git = yield* Git

      assert.strictEqual(yield* git.worktreeRoot, realpathSync(directory))
    }).pipe(Effect.provide(Git.layerAt(subdirectory)))
  })

  it.effect("shares the common dir between a repo and its linked worktree", () => {
    const directory = repoWithFeatureBranch()
    const linked = join(tempDirectory(), "linked")
    git(directory, "worktree", "add", "-q", linked, "main")
    const paths = (at: string) =>
      Effect.flatMap(Git, (git) => Effect.all([git.worktreeRoot, git.commonDir])).pipe(
        Effect.provide(Git.layerAt(at))
      )
    const commonDir = join(realpathSync(directory), ".git")
    return Effect.gen(function*() {
      const [mainRoot, mainCommonDir] = yield* paths(directory)
      const [linkedRoot, linkedCommonDir] = yield* paths(linked)

      assert.deepStrictEqual([mainRoot, linkedRoot], [realpathSync(directory), realpathSync(linked)])
      assert.deepStrictEqual([mainCommonDir, linkedCommonDir], [commonDir, commonDir])
    })
  })

  describe("snapshot", () => {
    const uncommittedWork = () => {
      const directory = repoWithFeatureBranch()
      writeFileSync(join(directory, ".gitignore"), "build/\n")
      git(directory, "add", ".gitignore")
      git(directory, "commit", "-q", "-m", "ignore build")
      writeFileSync(join(directory, "commit.ts"), "const a = 1\nconst b = 4\n")
      git(directory, "add", "commit.ts")
      writeFileSync(join(directory, "batch.ts"), "export type WriteBatch = { size: number }\n")
      mkdirSync(join(directory, "src"))
      writeFileSync(join(directory, "src", "fresh.ts"), "export const fresh = true\n")
      mkdirSync(join(directory, "build"))
      writeFileSync(join(directory, "build", "out.js"), "ignored\n")
      mkdirSync(join(directory, ".stackdiff"))
      writeFileSync(join(directory, ".stackdiff", "plan.json"), "{}\n")
      return directory
    }

    it.effect("holds staged, unstaged and untracked files but not ignored ones or plans, and leaves your index alone", () => {
      const directory = uncommittedWork()
      const index = readFileSync(join(directory, ".git", "index"))
      const status = git(directory, "status", "--porcelain")
      return Effect.gen(function*() {
        const git = yield* Git
        const { commit, untracked } = yield* git.snapshot
        const diff = yield* git.diff({ from: yield* git.head, to: commit, whitespace: "show" })

        assert.deepStrictEqual(diff.files.map((file) => [file._tag, file.path]), [
          ["Modified", "batch.ts"],
          ["Modified", "commit.ts"],
          ["Added", "src/fresh.ts"]
        ])
        assert.deepStrictEqual(untracked, [FilePath.make("src/fresh.ts")])
        assert.deepStrictEqual(yield* git.parentsOf(commit), [yield* git.head])
        assert.isTrue(readFileSync(join(directory, ".git", "index")).equals(index))
      }).pipe(
        Effect.provide(Git.layerAt(directory)),
        Effect.ensuring(Effect.sync(() => assert.strictEqual(git(directory, "status", "--porcelain"), status)))
      )
    })

    it.effect("is HEAD itself when nothing is uncommitted", () => {
      const directory = repoWithFeatureBranch()
      return Effect.gen(function*() {
        const git = yield* Git

        assert.deepStrictEqual(yield* git.snapshot, { commit: yield* git.head, untracked: [] })
      }).pipe(Effect.provide(Git.layerAt(directory)))
    })

    it.effect("writes no new commit while the files stay the same, and a new one when they change", () => {
      const directory = uncommittedWork()
      const objects = () => git(directory, "count-objects")
      return Effect.gen(function*() {
        const git = yield* Git
        const first = yield* git.snapshot
        const written = objects()
        const again = yield* git.snapshot
        const unchanged = objects()
        writeFileSync(join(directory, "src", "fresh.ts"), "export const fresh = false\n")
        const edited = yield* git.snapshot

        assert.strictEqual(again.commit, first.commit)
        assert.strictEqual(unchanged, written)
        assert.notStrictEqual(edited.commit, first.commit)
      }).pipe(Effect.provide(Git.layerAt(directory)))
    })

    it.effect("gives the same commit to a server started later", () => {
      const directory = uncommittedWork()
      const snapshot = Effect.flatMap(Git, (git) => git.snapshot).pipe(Effect.provide(Git.layerAt(directory)))
      return Effect.gen(function*() {
        assert.strictEqual((yield* snapshot).commit, (yield* snapshot).commit)
      })
    })

    it.effect("keeps commits reachable from refs/stackdiff/kept", () => {
      const directory = uncommittedWork()
      return Effect.gen(function*() {
        const service = yield* Git
        const { commit } = yield* service.snapshot
        yield* service.keep([commit, commit])
        yield* service.keep([commit])

        assert.strictEqual(git(directory, "for-each-ref", "--format=%(objectname)", "refs/stackdiff"), commit)
      }).pipe(Effect.provide(Git.layerAt(directory)))
    })
  })
})
