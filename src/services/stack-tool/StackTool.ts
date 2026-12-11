import { BunServices } from "@effect/platform-bun"
import { Context, Effect, FileSystem, Layer, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { delimiter, join } from "node:path"
import type { CommitSha } from "../../domain/ids"
import { PrNumber } from "../../domain/ids"
import { type BranchName, type GitHubPr, graphiteLink, PrActionFailed, toolChoices, type ToolChoices } from "../../domain/ship"
import { Git } from "../git/Git"
import { Store } from "../store/Store"

export interface NewPr {
  readonly branch: BranchName
  readonly commit: CommitSha
  readonly onto: string
  readonly trunk: string
  readonly title: string
  readonly body: string
  readonly below: ReadonlyArray<PrNumber>
}

interface OpenedPr {
  readonly number: PrNumber
  readonly url: string
}

export interface PushTo {
  readonly branch: string
  readonly commit: CommitSha
  readonly lease: CommitSha
}

export interface Retarget extends PushTo {
  readonly number: PrNumber
  readonly onto: string
}

type Action = PrActionFailed["action"]

const GhPr = Schema.Struct({
  number: PrNumber,
  state: Schema.Literals(["OPEN", "CLOSED", "MERGED"]),
  isDraft: Schema.Boolean,
  reviewDecision: Schema.String,
  comments: Schema.Array(Schema.Unknown),
  reviews: Schema.Array(Schema.Struct({ state: Schema.String }))
})

const GhPrJson = Schema.fromJsonString(GhPr)

const OpenPrsJson = Schema.fromJsonString(Schema.Array(Schema.Struct({ number: PrNumber, url: Schema.String })))

const decisions: Record<string, GitHubPr["decision"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested" }

const asks = new Set(["COMMENTED", "CHANGES_REQUESTED"])

const fromGh = (pr: typeof GhPr.Type): GitHubPr => ({
  number: pr.number,
  state: pr.state === "OPEN" ? "open" : pr.state === "MERGED" ? "merged" : "closed",
  draft: pr.isDraft,
  decision: decisions[pr.reviewDecision] ?? "none",
  comments: pr.comments.length + pr.reviews.filter((review) => asks.has(review.state)).length
})

const prFields = "number,state,isDraft,reviewDecision,comments,reviews"

const graphite = ["--no-interactive", "--no-edit", "--no-ai"]

export class StackTool extends Context.Service<StackTool, {
  readonly choices: Effect.Effect<ToolChoices>
  readonly open: (pr: NewPr) => Effect.Effect<OpenedPr, PrActionFailed>
  readonly push: (push: PushTo) => Effect.Effect<void, PrActionFailed>
  readonly retarget: (move: Retarget) => Effect.Effect<void, PrActionFailed>
  readonly status: (numbers: ReadonlyArray<PrNumber>) => Effect.Effect<ReadonlyArray<GitHubPr>, PrActionFailed>
}>()("stackdiff/services/StackTool") {
  static readonly layer = Layer.effect(
    StackTool,
    Effect.gen(function*() {
      const git = yield* Git
      const store = yield* Store
      const fs = yield* FileSystem.FileSystem
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const cwd = yield* git.worktreeRoot.pipe(Effect.orDie)
      const commonDir = yield* git.commonDir.pipe(Effect.orDie)

      const run = (action: Action) => (command: string, args: ReadonlyArray<string>) =>
        Effect.gen(function*() {
          const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd, stdin: "ignore" }))
          const [stdout, stderr, exitCode] = yield* Effect.all([
            handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
            handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
            handle.exitCode
          ], { concurrency: "unbounded" })
          if (exitCode !== 0) {
            return yield* new PrActionFailed({ action, reason: stderr.trim() || `${command} exited with ${exitCode}` })
          }
          return stdout
        }).pipe(
          Effect.scoped,
          Effect.catchTag("PlatformError", () => Effect.fail(new PrActionFailed({ action, reason: `${command} is not installed` })))
        )

      const gitFailed = (action: Action) =>
        Effect.mapError((error: { readonly _tag: string; readonly message: string; readonly stderr?: string }) =>
          new PrActionFailed({ action, reason: error.stderr ?? error.message })
        )

      const exists = (name: string) => fs.exists(join(commonDir, name)).pipe(Effect.orElseSucceed(() => false))

      const onPath = (command: string) =>
        Effect.map(
          Effect.forEach((process.env.PATH ?? "").split(delimiter), (dir) =>
            fs.exists(join(dir, command)).pipe(Effect.orElseSucceed(() => false))),
          (found) => found.includes(true)
        )

      const ghStackInstalled = run("status")("gh", ["extension", "list"]).pipe(
        Effect.map((out) => out.includes("gh-stack")),
        Effect.orElseSucceed(() => false)
      )

      const choices = Effect.gen(function*() {
        const gh = yield* onPath("gh")
        return toolChoices({
          gt: yield* onPath("gt"),
          graphiteRepo: yield* exists(".graphite_repo_config"),
          gh,
          ghStack: gh && (yield* ghStackInstalled),
          ghStackRepo: yield* exists("gh-stack")
        })
      })

      const tool = Effect.gen(function*() {
        const tool = yield* store.stackTool
        return tool === "auto" ? (yield* choices).auto : tool
      })

      const openedFrom = (url: string): Effect.Effect<OpenedPr, PrActionFailed> => {
        const match = /\/pull\/(\d+)/.exec(url)
        return match === null
          ? Effect.fail(new PrActionFailed({ action: "open", reason: `gh printed no pull request url: ${url.trim()}` }))
          : Effect.succeed({ number: PrNumber.make(Number(match[1])), url: url.trim().split("\n").at(-1) ?? url })
      }

      const openPrOf = (branch: string) =>
        run("open")("gh", ["pr", "list", "--head", branch, "--state", "open", "--json", "number,url"]).pipe(
          Effect.flatMap((out) =>
            Schema.decodeEffect(OpenPrsJson)(out).pipe(
              Effect.mapError(() => new PrActionFailed({ action: "open", reason: `gh pr list printed ${out.trim()}` }))
            )
          ),
          Effect.map((prs) => prs[0])
        )

      const createWithGh = Effect.fnUntraced(function*(pr: NewPr) {
        yield* git.push({ branch: pr.branch, commit: pr.commit, lease: null }).pipe(gitFailed("open"))
        const opened = yield* openPrOf(pr.branch)
        if (opened !== undefined) return opened
        const out = yield* run("open")("gh", [
          "pr",
          "create",
          "--draft",
          "--head",
          pr.branch,
          "--base",
          pr.onto,
          "--title",
          pr.title,
          "--body",
          pr.body
        ])
        return yield* openedFrom(out)
      })

      const openWithGraphite = Effect.fnUntraced(function*(pr: NewPr) {
        yield* git.setBranch({ branch: pr.branch, commit: pr.commit, lease: null }).pipe(gitFailed("open"))
        yield* run("open")("gt", ["track", pr.branch, "--parent", pr.onto, "--no-interactive"])
        yield* run("open")("gt", ["submit", "--branch", pr.branch, ...graphite, "--draft"])
        const opened = yield* openPrOf(pr.branch)
        if (opened === undefined) {
          return yield* new PrActionFailed({ action: "open", reason: `gt submit opened no PR for ${pr.branch}` })
        }
        yield* run("open")("gh", ["pr", "edit", String(opened.number), "--title", pr.title, "--body", pr.body])
        return { number: opened.number, url: graphiteLink(opened.url) }
      })

      const linkStack = (pr: NewPr, opened: OpenedPr) =>
        pr.below.length === 0
          ? Effect.void
          : run("open")("gh", ["stack", "link", "--base", pr.trunk, ...[...pr.below, opened.number].map(String)]).pipe(
            Effect.catch((failure) => Effect.logWarning("stackdiff could not link the PRs as a stack", failure.reason))
          )

      const pushWithGit = (action: Action) => (push: PushTo) => git.push(push).pipe(gitFailed(action))

      const submitWithGraphite = (action: Action) => (push: PushTo) =>
        git.setBranch(push).pipe(
          gitFailed(action),
          Effect.andThen(run(action)("gt", ["submit", "--branch", push.branch, ...graphite, "--update-only"]))
        )

      return StackTool.of({
        choices,
        open: Effect.fn("StackTool.open")(function*(pr) {
          switch (yield* tool) {
            case "git":
              return yield* createWithGh(pr)
            case "gh-stack": {
              const opened = yield* createWithGh(pr)
              yield* linkStack(pr, opened)
              return opened
            }
            case "graphite":
              return yield* openWithGraphite(pr)
          }
        }),
        push: Effect.fn("StackTool.push")(function*(push) {
          if ((yield* tool) === "graphite") return yield* submitWithGraphite("push")(push)
          yield* pushWithGit("push")(push)
        }),
        retarget: Effect.fn("StackTool.retarget")(function*(move) {
          if ((yield* tool) === "graphite") {
            yield* git.setBranch(move).pipe(gitFailed("retarget"))
            yield* run("retarget")("gt", ["track", move.branch, "--parent", move.onto, "--no-interactive"])
            return yield* submitWithGraphite("retarget")(move)
          }
          yield* pushWithGit("retarget")(move)
          yield* run("retarget")("gh", ["pr", "edit", String(move.number), "--base", move.onto])
        }),
        status: (numbers) =>
          Effect.forEach(numbers, (number) =>
            run("status")("gh", ["pr", "view", String(number), "--json", prFields]).pipe(
              Effect.flatMap((out) =>
                Schema.decodeEffect(GhPrJson)(out).pipe(
                  Effect.mapError(() => new PrActionFailed({ action: "status", reason: `gh pr view printed ${out.trim()}` }))
                )
              ),
              Effect.map(fromGh)
            ))
      })
    })
  ).pipe(Layer.provide(BunServices.layer))

  static readonly layerTest = (impl: Partial<StackTool["Service"]>) =>
    Layer.succeed(StackTool)({
      choices: Effect.succeed(toolChoices({ gt: false, graphiteRepo: false, gh: true, ghStack: false, ghStackRepo: false })),
      open: () => Effect.die("open is not part of this test"),
      push: () => Effect.die("push is not part of this test"),
      retarget: () => Effect.die("retarget is not part of this test"),
      status: () => Effect.succeed([]),
      ...impl
    })
}
