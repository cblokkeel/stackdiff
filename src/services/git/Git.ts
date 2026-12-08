import { BunServices } from "@effect/platform-bun"
import { Context, Effect, Layer, Ref, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { type Diff, pathsOf } from "../../domain/diff"
import { CommitSha, type FilePath } from "../../domain/ids"
import type { DiffSettings } from "../../domain/review"
import { parseDiff } from "./parseDiff"

export class NotAGitRepository extends Schema.TaggedError<NotAGitRepository>()("NotAGitRepository", {
  directory: Schema.String
}) {}

export class GitCommandFailed extends Schema.TaggedError<GitCommandFailed>()("GitCommandFailed", {
  args: Schema.Array(Schema.String),
  exitCode: Schema.Int,
  stderr: Schema.String
}) {}

export class NoBaseBranch extends Schema.TaggedError<NoBaseBranch>()("NoBaseBranch", {
  directory: Schema.String
}) {}

export class NotABranchCommit extends Schema.TaggedError<NotABranchCommit>()("NotABranchCommit", {
  ref: Schema.String,
  base: Schema.String
}) {}

export type GitError = NotAGitRepository | GitCommandFailed

export interface DiffRange {
  readonly from: CommitSha
  readonly to: CommitSha
  readonly whitespace: DiffSettings["whitespace"]
  readonly paths?: ReadonlyArray<FilePath>
}

export interface TestRepo {
  readonly head: CommitSha
  readonly mergeBase: CommitSha
  readonly branch: string | null
  readonly diff: Diff
  readonly diffsSince?: ReadonlyMap<CommitSha, Diff>
}

export class Git extends Context.Service<Git, {
  readonly head: Effect.Effect<CommitSha, GitError>
  readonly branch: Effect.Effect<string | null, GitError>
  readonly defaultBase: Effect.Effect<string, GitError | NoBaseBranch>
  readonly mergeBase: (ref: string) => Effect.Effect<CommitSha, GitError>
  readonly branchCommit: (ref: string, base: string) => Effect.Effect<CommitSha, GitError | NotABranchCommit>
  readonly diff: (range: DiffRange) => Effect.Effect<Diff, GitError>
  readonly worktreeRoot: Effect.Effect<string, GitError>
  readonly commonDir: Effect.Effect<string, GitError>
}>()("stackdiff/services/Git") {
  static readonly layerAt = (directory: string) =>
    Layer.effect(
      Git,
      Effect.gen(function*() {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

        const spawnGit = (args: ReadonlyArray<string>) =>
          Effect.gen(function*() {
            const handle = yield* spawner.spawn(
              ChildProcess.make("git", ["-c", "core.quotePath=false", ...args], { cwd: directory })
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

        const run = Effect.fnUntraced(function*(args: ReadonlyArray<string>) {
          const { stdout, stderr, exitCode } = yield* spawnGit(args)
          if (stderr.includes("not a git repository")) {
            return yield* new NotAGitRepository({ directory })
          }
          if (exitCode !== 0) {
            return yield* new GitCommandFailed({ args, exitCode, stderr: stderr.trim() })
          }
          return stdout
        })

        const sha = (args: ReadonlyArray<string>) => run(args).pipe(Effect.map((out) => CommitSha.make(out.trim())))

        const line = (args: ReadonlyArray<string>) => run(args).pipe(Effect.map((out) => out.trim()))

        const refExists = (ref: string) =>
          run(["rev-parse", "--verify", "--quiet", ref]).pipe(
            Effect.as(true),
            Effect.catchTag("GitCommandFailed", () => Effect.succeed(false))
          )

        const localDefaultBase = Effect.gen(function*() {
          for (const branch of ["main", "master"]) {
            if (yield* refExists(`refs/heads/${branch}`)) return branch
          }
          return yield* new NoBaseBranch({ directory })
        })

        return Git.of({
          head: sha(["rev-parse", "--verify", "HEAD"]),
          branch: run(["branch", "--show-current"]).pipe(Effect.map((out) => out.trim() || null)),
          defaultBase: run(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).pipe(
            Effect.map((out) => out.trim()),
            Effect.catchTag("GitCommandFailed", () => localDefaultBase)
          ),
          mergeBase: (ref) => sha(["merge-base", ref, "HEAD"]),
          branchCommit: Effect.fnUntraced(function*(ref, base) {
            const notOnBranch = new NotABranchCommit({ ref, base })
            const commit = yield* sha(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]).pipe(
              Effect.catchTag("GitCommandFailed", () => Effect.fail(notOnBranch))
            )
            const onBranch = (yield* run(["rev-list", `${base}..HEAD`])).split("\n")
            if (!onBranch.includes(commit)) return yield* notOnBranch
            return commit
          }),
          diff: (range) =>
            run([
              "diff",
              "--no-color",
              "--no-ext-diff",
              "--find-renames",
              ...(range.whitespace === "hide" ? ["--ignore-all-space"] : []),
              range.from,
              range.to,
              "--",
              ...(range.paths ?? [])
            ]).pipe(Effect.map(parseDiff)),
          worktreeRoot: line(["rev-parse", "--show-toplevel"]),
          commonDir: line(["rev-parse", "--path-format=absolute", "--git-common-dir"])
        })
      })
    ).pipe(Layer.provide(BunServices.layer))

  static readonly layerTest = (repo: Ref.Ref<TestRepo>) =>
    Layer.succeed(Git)({
      head: Ref.get(repo).pipe(Effect.map((current) => current.head)),
      branch: Ref.get(repo).pipe(Effect.map((current) => current.branch)),
      defaultBase: Effect.succeed("main"),
      mergeBase: () => Ref.get(repo).pipe(Effect.map((current) => current.mergeBase)),
      branchCommit: (ref) => Effect.succeed(CommitSha.make(ref)),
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
      commonDir: Effect.succeed("/repo/.git")
    })
}
