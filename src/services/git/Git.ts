import { BunServices } from "@effect/platform-bun"
import { Context, Effect, FileSystem, Layer, Option, Ref, Schema, Semaphore, Stream } from "effect"
import { dirname } from "node:path"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { type Diff, pathsOf } from "../../domain/diff"
import { CommitSha, FilePath } from "../../domain/ids"
import type { DiffSettings } from "../../domain/review"
import { parseDiff } from "./parseDiff"

class NotAGitRepository extends Schema.TaggedError<NotAGitRepository>()("NotAGitRepository", {
  directory: Schema.String
}) {}

class GitCommandFailed extends Schema.TaggedError<GitCommandFailed>()("GitCommandFailed", {
  args: Schema.Array(Schema.String),
  exitCode: Schema.Int,
  stderr: Schema.String
}) {}

export class NoBaseBranch extends Schema.TaggedError<NoBaseBranch>()("NoBaseBranch", {
  directory: Schema.String
}) {}

export class MergeConflict extends Schema.TaggedError<MergeConflict>()("MergeConflict", {
  paths: Schema.Array(FilePath)
}) {}

export class LeaseBroken extends Schema.TaggedError<LeaseBroken>()("LeaseBroken", {
  branches: Schema.Array(Schema.String)
}) {}

export type GitError = NotAGitRepository | GitCommandFailed

const TreeSha = Schema.String.pipe(Schema.brand("TreeSha"))
export type TreeSha = typeof TreeSha.Type

interface TreeEntry {
  readonly mode: string
  readonly blob: string
}

export interface TreeChange {
  readonly path: FilePath
  readonly entry: TreeEntry | null
}

interface NewCommit {
  readonly tree: TreeSha
  readonly parents: ReadonlyArray<CommitSha>
  readonly message: string
}

export interface BranchMove {
  readonly branch: string
  readonly commit: CommitSha
  readonly lease: CommitSha | null
}

interface DiffRange {
  readonly from: CommitSha
  readonly to: CommitSha
  readonly whitespace: DiffSettings["whitespace"]
  readonly paths?: ReadonlyArray<FilePath>
}

export interface WorktreeSnapshot {
  readonly commit: CommitSha
  readonly untracked: ReadonlyArray<FilePath>
}

interface LastSnapshot {
  readonly head: string
  readonly indexes: string
  readonly snapshot: WorktreeSnapshot
}

export interface TestRepo {
  readonly head: CommitSha
  readonly mergeBase: CommitSha
  readonly branch: string | null
  readonly diff: Diff
  readonly diffsSince?: ReadonlyMap<CommitSha, Diff>
  readonly untracked?: ReadonlyArray<FilePath>
  readonly files?: ReadonlyMap<FilePath, string>
}

interface GitOptions {
  readonly env?: Record<string, string>
  readonly input?: string
}

export class Git extends Context.Service<Git, {
  readonly head: Effect.Effect<CommitSha, GitError>
  readonly snapshot: Effect.Effect<WorktreeSnapshot, GitError>
  readonly keep: (commits: ReadonlyArray<CommitSha>) => Effect.Effect<void, GitError>
  readonly branch: Effect.Effect<string | null, GitError>
  readonly defaultBase: Effect.Effect<string, GitError | NoBaseBranch>
  readonly mergeBase: (ref: string) => Effect.Effect<CommitSha, GitError>
  readonly diff: (range: DiffRange) => Effect.Effect<Diff, GitError>
  readonly worktreeRoot: Effect.Effect<string, GitError>
  readonly commonDir: Effect.Effect<string, GitError>
  readonly entryAt: (commit: CommitSha, path: FilePath) => Effect.Effect<TreeEntry | null, GitError>
  readonly readFile: (commit: CommitSha, path: FilePath) => Effect.Effect<string, GitError>
  readonly writeBlob: (text: string) => Effect.Effect<string, GitError>
  readonly writeTree: (base: CommitSha, changes: ReadonlyArray<TreeChange>) => Effect.Effect<TreeSha, GitError>
  readonly commitTree: (commit: NewCommit) => Effect.Effect<CommitSha, GitError>
  readonly mergeTree: (
    merge: { readonly base: CommitSha; readonly ours: CommitSha; readonly theirs: CommitSha }
  ) => Effect.Effect<TreeSha, GitError | MergeConflict>
  readonly parentsOf: (commit: CommitSha) => Effect.Effect<ReadonlyArray<CommitSha>, GitError>
  readonly fetch: (branch: string) => Effect.Effect<CommitSha, GitError>
  readonly push: (moves: ReadonlyArray<BranchMove>) => Effect.Effect<void, GitError | LeaseBroken>
  readonly setBranch: (move: BranchMove) => Effect.Effect<void, GitError>
  readonly treeOf: (commit: CommitSha) => Effect.Effect<TreeSha, GitError>
  readonly moveHead: (branch: string) => Effect.Effect<void, GitError>
}>()("stackdiff/services/Git") {
  static readonly layerAt = (directory: string) =>
    Layer.effect(
      Git,
      Effect.gen(function*() {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const fs = yield* FileSystem.FileSystem

        const spawnGit = (args: ReadonlyArray<string>, options: GitOptions = {}) =>
          Effect.gen(function*() {
            const handle = yield* spawner.spawn(
              ChildProcess.make("git", ["-c", "core.quotePath=false", ...args], {
                cwd: directory,
                extendEnv: true,
                env: options.env,
                stdin: options.input === undefined ? "ignore" : Stream.make(new TextEncoder().encode(options.input))
              })
            )
            const [stdout, stderr, exitCode] = yield* Effect.all([
              handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
              handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
              handle.exitCode
            ], { concurrency: "unbounded" })
            return { stdout, stderr, exitCode }
          }).pipe(
            Effect.scoped,
            Effect.mapError((cause) => new GitCommandFailed({ args, exitCode: -1, stderr: cause.message }))
          )

        const run = Effect.fnUntraced(function*(args: ReadonlyArray<string>, options: GitOptions = {}) {
          const { stdout, stderr, exitCode } = yield* spawnGit(args, options)
          if (stderr.includes("not a git repository")) {
            return yield* new NotAGitRepository({ directory })
          }
          if (exitCode !== 0) {
            return yield* new GitCommandFailed({ args, exitCode, stderr: stderr.trim() })
          }
          return stdout
        })

        const sha = (args: ReadonlyArray<string>, options: GitOptions = {}) =>
          run(args, options).pipe(Effect.map((out) => CommitSha.make(out.trim())))

        const pushedBranch = (porcelainLine: string) => porcelainLine.split("\t")[1]?.replace(/^.*?:refs\/heads\//, "") ?? porcelainLine

        const lease = (move: BranchMove) =>
          move.lease === null ? [] : [`--force-with-lease=refs/heads/${move.branch}:${move.lease}`]

        const writeTree = Effect.fnUntraced(function*(base: CommitSha, changes: ReadonlyArray<TreeChange>) {
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "stackdiff-index-" })
          const env = { GIT_INDEX_FILE: `${scratch}/index` }
          yield* run(["read-tree", base], { env })
          const info = changes.map((change) =>
            change.entry === null
              ? `0 0000000000000000000000000000000000000000\t${change.path}`
              : `${change.entry.mode} ${change.entry.blob}\t${change.path}`
          )
          if (info.length > 0) yield* run(["update-index", "--index-info"], { env, input: `${info.join("\n")}\n` })
          return TreeSha.make((yield* run(["write-tree"], { env })).trim())
        }, Effect.scoped, Effect.mapError((error) =>
          error._tag === "PlatformError"
            ? new GitCommandFailed({ args: ["write-tree"], exitCode: -1, stderr: error.message })
            : error
        ))

        const line = (args: ReadonlyArray<string>, options: GitOptions = {}) =>
          run(args, options).pipe(Effect.map((out) => out.trim()))

        const datedLike = (commits: ReadonlyArray<string>) =>
          line(["log", "-1", "--format=%cd", "--date=raw", ...commits]).pipe(
            Effect.map((date) => ({ GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }))
          )

        const refExists = (ref: string) =>
          run(["rev-parse", "--verify", "--quiet", ref]).pipe(
            Effect.as(true),
            Effect.catchTag("GitCommandFailed", () => Effect.succeed(false))
          )

        const remembered = <A>(capacity: number) => {
          const results = new Map<string, A>()
          return <E>(key: string, compute: Effect.Effect<A, E>) =>
            Effect.suspend(() => {
              const known = results.get(key)
              if (known !== undefined) return Effect.succeed(known)
              return Effect.tap(compute, (result) =>
                Effect.sync(() => {
                  if (results.size >= capacity) results.delete(results.keys().next().value!)
                  results.set(key, result)
                }))
            })
        }
        const isObjectId = (ref: string) => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(ref)
        const diffs = remembered<Diff>(200)
        const parents = remembered<ReadonlyArray<CommitSha>>(200)

        const snapshotIndexes = yield* Effect.cached(Effect.gen(function*() {
          const [yours = "", ours = ""] = (yield* run([
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "index",
            "--git-path",
            "stackdiff/snapshot.index"
          ])).trim().split("\n")
          yield* fs.makeDirectory(dirname(ours), { recursive: true }).pipe(Effect.orDie)
          return { yours, ours }
        }))

        const stampOf = (path: string) =>
          fs.stat(path).pipe(
            Effect.map((info) => `${Option.getOrUndefined(info.mtime)?.getTime()}:${Option.getOrUndefined(info.ino)}:${info.size}`),
            Effect.orElseSucceed(() => "missing")
          )

        const copyKeepingMtime = (from: string, to: string) =>
          Effect.gen(function*() {
            const { mtime } = yield* fs.stat(from)
            yield* fs.copyFile(from, to)
            yield* Option.match(mtime, { onNone: () => Effect.void, onSome: (time) => fs.utimes(to, time, time) })
          })

        const wholeTreeButPlans = [":/", ":(top,exclude).stackdiff"]
        const lastSnapshot = yield* Ref.make<LastSnapshot | null>(null)
        const oneSnapshotAtATime = yield* Semaphore.make(1)
        const snapshotAuthor = {
          GIT_AUTHOR_NAME: "stackdiff",
          GIT_AUTHOR_EMAIL: "stackdiff@localhost",
          GIT_COMMITTER_NAME: "stackdiff",
          GIT_COMMITTER_EMAIL: "stackdiff@localhost"
        }

        const snapshot = Effect.gen(function*() {
          const { yours, ours } = yield* snapshotIndexes
          const [head = "", headTree = ""] = (yield* run(["rev-parse", "HEAD", "HEAD^{tree}"])).trim().split("\n")
          const last = yield* Ref.get(lastSnapshot)
          const yoursNow = yield* stampOf(yours)
          if (!last?.indexes.startsWith(`${yoursNow} `)) {
            yield* (yoursNow === "missing" ? fs.remove(ours, { force: true }) : copyKeepingMtime(yours, ours)).pipe(Effect.orDie)
          }
          const env = { GIT_INDEX_FILE: ours }
          yield* run(["add", "--all", "--", ...wholeTreeButPlans], { env })
          const indexes = `${yoursNow} ${yield* stampOf(ours)}`
          if (last !== null && last.head === head && last.indexes === indexes) return last.snapshot
          const tree = (yield* run(["write-tree"], { env })).trim()
          const untracked = (yield* run(["ls-files", "--others", "--exclude-standard", "--full-name", "-z", "--", ...wholeTreeButPlans]))
            .split("\0").filter((path) => path !== "").map((path) => FilePath.make(path))
          const commit = tree === headTree ? CommitSha.make(head) : yield* sha(
            ["commit-tree", "--no-gpg-sign", tree, "-p", head, "-m", "stackdiff snapshot"],
            { env: { ...snapshotAuthor, ...yield* datedLike([head]) } }
          )
          const taken = { commit, untracked }
          yield* Ref.set(lastSnapshot, { head, indexes, snapshot: taken })
          return taken
        }).pipe(oneSnapshotAtATime.withPermit)

        const kept = new Set<string>()

        const localDefaultBase = Effect.gen(function*() {
          for (const branch of ["main", "master"]) {
            if (yield* refExists(`refs/heads/${branch}`)) return branch
          }
          return yield* new NoBaseBranch({ directory })
        })

        return Git.of({
          head: sha(["rev-parse", "--verify", "HEAD"]),
          snapshot,
          keep: Effect.fnUntraced(function*(commits) {
            const fresh = [...new Set(commits)].filter((commit) => isObjectId(commit) && !kept.has(commit))
            if (fresh.length === 0) return
            yield* run(["update-ref", "--stdin"], {
              input: fresh.map((commit) => `update refs/stackdiff/kept/${commit} ${commit}\n`).join("")
            })
            fresh.forEach((commit) => kept.add(commit))
          }),
          branch: run(["branch", "--show-current"]).pipe(Effect.map((out) => out.trim() || null)),
          defaultBase: run(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).pipe(
            Effect.map((out) => out.trim()),
            Effect.catchTag("GitCommandFailed", () => localDefaultBase)
          ),
          mergeBase: (ref) => sha(["merge-base", ref, "HEAD"]),
          diff: (range) => {
            const args = [
              "diff",
              "--no-color",
              "--no-ext-diff",
              "--find-renames",
              ...(range.whitespace === "hide" ? ["--ignore-all-space"] : []),
              range.from,
              range.to,
              "--",
              ...(range.paths ?? [])
            ]
            const diff = run(args).pipe(Effect.map(parseDiff))
            return isObjectId(range.from) && isObjectId(range.to) ? diffs(args.join("\0"), diff) : diff
          },
          worktreeRoot: line(["rev-parse", "--show-toplevel"]),
          commonDir: line(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
          entryAt: (commit, path) =>
            run(["ls-tree", "--full-tree", commit, "--", path]).pipe(Effect.map((out) => {
              const [mode, , blob] = out.split("\t")[0]?.split(" ") ?? []
              return mode === undefined || blob === undefined ? null : { mode, blob }
            })),
          readFile: (commit, path) => run(["cat-file", "blob", `${commit}:${path}`]),
          writeBlob: (text) => line(["hash-object", "-w", "--stdin"], { input: text }),
          writeTree,
          commitTree: Effect.fnUntraced(function*(commit) {
            return yield* sha(["commit-tree", commit.tree, ...commit.parents.flatMap((parent) => ["-p", parent]), "-F", "-"], {
              input: commit.message,
              env: yield* datedLike(commit.parents)
            })
          }),
          mergeTree: Effect.fnUntraced(function*(merge) {
            const args = ["merge-tree", "--write-tree", "--name-only", "--merge-base", merge.base, merge.ours, merge.theirs]
            const { stdout, stderr, exitCode } = yield* spawnGit(args)
            const [tree = "", ...rest] = stdout.trim().split("\n")
            if (exitCode === 0) return TreeSha.make(tree)
            if (exitCode !== 1) return yield* new GitCommandFailed({ args, exitCode, stderr: stderr.trim() })
            const end = rest.indexOf("")
            return yield* new MergeConflict({ paths: rest.slice(0, end === -1 ? undefined : end).map((path) => FilePath.make(path)) })
          }),
          parentsOf: (commit) => {
            const read = run(["rev-list", "--parents", "-n", "1", commit]).pipe(
              Effect.map((out) => out.trim().split(" ").slice(1).map((parent) => CommitSha.make(parent)))
            )
            return isObjectId(commit) ? parents(commit, read) : read
          },
          fetch: (branch) =>
            run(["fetch", "--quiet", "origin", `refs/heads/${branch}`]).pipe(
              Effect.andThen(sha(["rev-parse", "--verify", "FETCH_HEAD^{commit}"]))
            ),
          push: Effect.fnUntraced(function*(moves) {
            const args = [
              "push",
              "--atomic",
              "--porcelain",
              ...moves.flatMap(lease),
              "origin",
              ...moves.map((move) => `${move.commit}:refs/heads/${move.branch}`)
            ]
            const { stdout, stderr, exitCode } = yield* spawnGit(args)
            if (exitCode === 0) return
            const rejected = stdout.split("\n").filter((line) => line.startsWith("!"))
            const stale = rejected.filter((line) => line.endsWith("(stale info)"))
            if (stale.length > 0) return yield* new LeaseBroken({ branches: stale.map(pushedBranch) })
            return yield* new GitCommandFailed({ args, exitCode, stderr: [...rejected, stderr.trim()].join("\n") })
          }),
          setBranch: Effect.fnUntraced(function*(move) {
            const ref = `refs/heads/${move.branch}`
            const tip = yield* run(["rev-parse", "--verify", "--quiet", ref]).pipe(
              Effect.map((out) => out.trim()),
              Effect.catchTag("GitCommandFailed", () => Effect.succeed(""))
            )
            if (tip !== move.commit) yield* run(["update-ref", ref, move.commit, move.lease ?? ""])
          }),
          treeOf: (commit) => line(["rev-parse", "--verify", `${commit}^{tree}`]).pipe(Effect.map((tree) => TreeSha.make(tree))),
          moveHead: (branch) =>
            run(["symbolic-ref", "HEAD", `refs/heads/${branch}`]).pipe(
              Effect.andThen(run(["reset", "--quiet", "--mixed", `refs/heads/${branch}`])),
              Effect.asVoid
            )
        })
      })
    ).pipe(Layer.provide(BunServices.layer))

  static readonly layerTest = (repo: Ref.Ref<TestRepo>) =>
    Layer.succeed(Git)({
      head: Ref.get(repo).pipe(Effect.map((current) => current.head)),
      snapshot: Ref.get(repo).pipe(Effect.map((current) => ({ commit: current.head, untracked: current.untracked ?? [] }))),
      keep: () => Effect.void,
      branch: Ref.get(repo).pipe(Effect.map((current) => current.branch)),
      defaultBase: Effect.succeed("main"),
      mergeBase: () => Ref.get(repo).pipe(Effect.map((current) => current.mergeBase)),
      diff: (range) =>
        Ref.get(repo).pipe(
          Effect.flatMap((current) => {
            const diff = range.from === current.mergeBase ? current.diff : current.diffsSince?.get(range.from)
            if (diff === undefined) {
              return Effect.fail(
                new GitCommandFailed({ args: ["diff", range.from], exitCode: 128, stderr: "bad object" })
              )
            }
            const paths = range.paths
            return Effect.succeed(
              paths === undefined ? diff : { files: diff.files.filter((file) => pathsOf([file]).some((path) => paths.includes(path))) }
            )
          })
        ),
      worktreeRoot: Effect.succeed("/repo"),
      commonDir: Effect.succeed("/repo/.git"),
      entryAt: () => Effect.succeed(null),
      readFile: (_, path) => Ref.get(repo).pipe(Effect.map((current) => current.files?.get(path) ?? "")),
      writeBlob: () => Effect.succeed("blob"),
      writeTree: () => Effect.succeed(TreeSha.make("tree")),
      commitTree: (commit) => Effect.succeed(CommitSha.make(`commit-of-${commit.tree}`)),
      mergeTree: () => Effect.succeed(TreeSha.make("merged")),
      parentsOf: () => Effect.succeed([]),
      fetch: (branch) => Effect.succeed(CommitSha.make(`tip-of-${branch}`)),
      push: () => Effect.void,
      setBranch: () => Effect.void,
      treeOf: () => Effect.succeed(TreeSha.make("tree")),
      moveHead: (branch) => Ref.update(repo, (current) => ({ ...current, branch }))
    })
}
