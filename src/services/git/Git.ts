import { BunServices } from "@effect/platform-bun"
import { Context, Effect, Layer, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import type { Diff } from "../../domain/diff"
import { CommitSha } from "../../domain/ids"
import { parseDiff } from "./parseDiff"

export class NotAGitRepository extends Schema.TaggedError<NotAGitRepository>()("NotAGitRepository", {
  directory: Schema.String
}) {}

export class GitCommandFailed extends Schema.TaggedError<GitCommandFailed>()("GitCommandFailed", {
  args: Schema.Array(Schema.String),
  exitCode: Schema.Int,
  stderr: Schema.String
}) {}

export type GitError = NotAGitRepository | GitCommandFailed

export class Git extends Context.Service<Git, {
  readonly head: Effect.Effect<CommitSha, GitError>
  readonly mergeBase: (ref: string) => Effect.Effect<CommitSha, GitError>
  readonly diff: (base: CommitSha, head: CommitSha) => Effect.Effect<Diff, GitError>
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

        return Git.of({
          head: sha(["rev-parse", "--verify", "HEAD"]),
          mergeBase: (ref) => sha(["merge-base", ref, "HEAD"]),
          diff: (base, head) =>
            run(["diff", "--no-color", "--no-ext-diff", "--find-renames", base, head]).pipe(Effect.map(parseDiff))
        })
      })
    ).pipe(Layer.provide(BunServices.layer))

  static readonly layerTest = (repo: {
    readonly head: CommitSha
    readonly mergeBase: CommitSha
    readonly diff: Diff
  }) =>
    Layer.succeed(Git)({
      head: Effect.succeed(repo.head),
      mergeBase: () => Effect.succeed(repo.mergeBase),
      diff: () => Effect.succeed(repo.diff)
    })
}
