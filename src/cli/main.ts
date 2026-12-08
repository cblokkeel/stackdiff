#!/usr/bin/env bun
import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Console, Data, Effect, Layer, Option, Runtime, Schema } from "effect"
import { Argument, CliError, CliOutput, Command, Flag } from "effect/cli"
import { FetchHttpClient } from "effect/http"
import type { ServeError } from "effect/http/HttpServerError"
import { HttpApiClient } from "effect/http-api"
import type { PlatformError } from "effect/PlatformError"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import packageJson from "../../package.json" with { type: "json" }
import { Api, type ChangeMoved, SessionStatus } from "../api/Api"
import type { AgentReply } from "../domain/comments"
import { CommentId, EventId, PlanId, ReplyId } from "../domain/ids"
import { type Plan, PlanJson, PlanProblem } from "../domain/plan"
import { SessionEventJson } from "../domain/session"
import { Git, type GitError, type NoBaseBranch } from "../services/git/Git"
import { ensureServer, runningServer, type ServerInfo, type ServerStartTimeout, stopServer } from "../server/daemon"
import { serve as serveForeground } from "../server/main"

type Failure =
  | GitError
  | NoBaseBranch
  | ServerStartTimeout
  | ServeError
  | PlatformError
  | ChangeMoved
  | PlanNotSent
  | ServerUnreachable
  | ReplyKindsClash
  | NoServer

const describe = (error: Failure): string => {
  switch (error._tag) {
    case "NotAGitRepository":
      return `not a git repository (${error.directory})`
    case "NoBaseBranch":
      return "no base branch (origin/HEAD, main or master); pass --base <ref>"
    case "GitCommandFailed":
      return `git ${error.args.join(" ")} failed: ${error.stderr}`
    case "ServerStartTimeout":
      return `the server did not start in time, see ${error.logFile}`
    case "ServeError":
      return `could not listen: ${error.message}`
    case "PlatformError":
      return error.message
    case "ChangeMoved":
      return "the branch moved while the plan was checked; run open --plan again"
    case "PlanNotSent":
      return `could not send the plan: ${error.reason}`
    case "ServerUnreachable":
      return `could not reach the review server: ${error.reason}`
    case "ReplyKindsClash":
      return "use --commit or --question, not both"
    case "NoServer":
      return "no review server for this worktree; run stackdiff open --plan again to rejoin the session"
  }
}

type Stopped = PlanNotOpened | WaitTimedOut | SessionOver | CommentClosed

const reportFailures = Effect.mapError((error: Failure | Stopped) =>
  error._tag === "PlanNotOpened" || error._tag === "WaitTimedOut" || error._tag === "SessionOver" ||
    error._tag === "CommentClosed"
    ? error
    : new CliError.UserError({ cause: error, userMessage: `stackdiff: ${describe(error)}` })
)

const oneLineErrors = CliOutput.layer({ ...CliOutput.defaultFormatter(), formatError: (error) => error.message })

const inWorktree = Effect.provide(Git.layerAt(process.cwd()))

const base = Flag.String("base").pipe(
  Flag.withDescription("Branch or commit to diff against (default: origin/HEAD, main or master)"),
  Flag.optional
)

const openBrowser = Effect.fnUntraced(function*(url: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const opener = process.platform === "darwin" ? "open" : "xdg-open"
  yield* Effect.ignore(spawner.exitCode(ChildProcess.make(opener, [url])))
})

class PlanNotOpened extends Data.TaggedError("PlanNotOpened") {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

class PlanNotSent extends Data.TaggedError("PlanNotSent")<{ readonly reason: string }> {}

class WaitTimedOut extends Data.TaggedError("WaitTimedOut") {
  override readonly [Runtime.errorExitCode] = 3
  override readonly [Runtime.errorReported] = false
}

class SessionOver extends Data.TaggedError("SessionOver") {
  override readonly [Runtime.errorExitCode] = 4
  override readonly [Runtime.errorReported] = false
}

class CommentClosed extends Data.TaggedError("CommentClosed") {
  override readonly [Runtime.errorExitCode] = 5
  override readonly [Runtime.errorReported] = false
}

class ServerUnreachable extends Data.TaggedError("ServerUnreachable")<{ readonly reason: string }> {}

const exitWith = <E>(error: E, message: string) =>
  Console.error(`stackdiff: ${message}`).pipe(Effect.andThen(Effect.fail(error)))

class ReplyKindsClash extends Data.TaggedError("ReplyKindsClash") {}

class NoServer extends Data.TaggedError("NoServer") {}

const PlanRefusal = Schema.Union([
  Schema.Struct({ malformed: Schema.String }),
  Schema.Struct({ problems: Schema.Array(PlanProblem) })
])

const refuse = (refusal: typeof PlanRefusal.Type) =>
  Schema.encodeEffect(Schema.fromJsonString(PlanRefusal))(refusal).pipe(
    Effect.orDie,
    Effect.flatMap(Console.log),
    Effect.andThen(Effect.fail(new PlanNotOpened()))
  )

const readPlan = (text: string) =>
  Schema.decodeEffect(PlanJson)(text).pipe(Effect.catch((error) => refuse({ malformed: error.message })))

const untimed: BunFetchRequestInit = { timeout: false }

const withoutFetchTimeout = Layer.provide(FetchHttpClient.layer, Layer.succeed(FetchHttpClient.RequestInit)(untimed))

const clientFor = (server: ServerInfo) =>
  HttpApiClient.make(Api, { baseUrl: `http://127.0.0.1:${server.port}` }).pipe(Effect.provide(withoutFetchTimeout))

const changeOf = Effect.fnUntraced(function*(server: ServerInfo) {
  const git = yield* Git
  return { branch: yield* git.branch, base: server.base, head: yield* git.head }
})

const unreachable = (error: { readonly message: string }) => new ServerUnreachable({ reason: error.message })

const openSession = Effect.fnUntraced(function*(server: ServerInfo, plan: Plan) {
  const change = yield* changeOf(server)
  const client = yield* clientFor(server)
  yield* client.change.plan({ payload: { change, id: PlanId.make(crypto.randomUUID()), plan } }).pipe(
    Effect.mapError((error) =>
      error._tag === "ChangeMoved" || error._tag === "PlanRefused" ? error : new PlanNotSent({ reason: error.message })
    ),
    Effect.catchTag("PlanRefused", ({ problems }) => refuse({ problems }))
  )
  return yield* client.session.open({ payload: { change, agent: plan.agent ?? "agent" } }).pipe(
    Effect.mapError((error) => error._tag === "ChangeMoved" ? error : unreachable(error))
  )
})

const inSession = Effect.gen(function*() {
  const server = yield* runningServer
  if (Option.isNone(server)) return yield* new NoServer()
  return { client: yield* clientFor(server.value), change: yield* changeOf(server.value) }
})

const sessionEnded = () => exitWith(new SessionOver(), "the session has ended")

const open = Command.make(
  "open",
  {
    base,
    browser: Flag.Boolean("browser").pipe(
      Flag.withDescription("Open the review in the browser (--no-browser to skip)"),
      Flag.withDefault(true)
    ),
    plan: Flag.FileText("plan").pipe(
      Flag.withDescription("The agent's chunk plan (plan.json); refused with exit 2 if it breaks the rules"),
      Flag.optional
    )
  },
  Effect.fnUntraced(function*({ base, browser, plan: planText }) {
    const plan = Option.isSome(planText) ? yield* readPlan(planText.value) : undefined
    const server = yield* ensureServer(base)
    if (plan !== undefined) {
      const { session, chunks } = yield* openSession(server, plan)
      yield* Console.log(`session ${session} · ${chunks === 1 ? "1 chunk" : `${chunks} chunks`} · opened in stackdiff`)
    }
    const url = `http://127.0.0.1:${server.port}/`
    yield* Console.log(url)
    if (browser) yield* openBrowser(url)
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("Start this worktree's review server if needed and open it; with --plan, start a session"))

const durations = { s: 1_000, m: 60_000, h: 3_600_000 } as const

const millisOf = (text: string) => {
  const match = /^(\d+)(s|m|h)$/.exec(text)
  const amount = Number(match?.[1])
  const unit = match?.[2] as keyof typeof durations | undefined
  return unit === undefined || amount === 0 ? Option.none() : Option.some(amount * durations[unit])
}

const wait = Command.make(
  "wait",
  {
    timeout: Flag.String("timeout").pipe(
      Flag.withDescription("Give up after this long: 90s, 30m, 2h (exit 3)"),
      Flag.withDefault("30m"),
      Flag.filterMap(millisOf, (text) => `write the timeout as 90s, 30m or 2h, not ${text}`)
    )
  },
  Effect.fnUntraced(function*({ timeout }) {
    const { client, change } = yield* inSession
    const { events } = yield* client.session.wait({ payload: { change, timeout } }).pipe(
      Effect.catchTag("SessionEnded", sessionEnded),
      Effect.mapError((error) => error._tag === "ChangeMoved" || error._tag === "SessionOver" ? error : unreachable(error))
    )
    if (events.length === 0) return yield* exitWith(new WaitTimedOut(), "wait timed out")
    for (const event of events) yield* Console.log(yield* Schema.encodeEffect(SessionEventJson)(event).pipe(Effect.orDie))
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("Block until the reviewer sends something, print it as JSON lines (exit 3 timeout, 4 ended)"))

const reply = Command.make(
  "reply",
  {
    comment: Argument.String("comment").pipe(Argument.withDescription("The comment's id, from the event")),
    text: Argument.String("text").pipe(Argument.withDescription("Your reply")),
    commit: Flag.String("commit").pipe(Flag.withDescription("The commit that fixes it: marks it Addressed"), Flag.optional),
    question: Flag.Boolean("question").pipe(
      Flag.withDescription("Ask the reviewer; their answer comes back through wait"),
      Flag.withDefault(false)
    )
  },
  Effect.fnUntraced(function*({ comment, text, commit, question }) {
    if (Option.isSome(commit) && question) {
      return yield* new ReplyKindsClash()
    }
    const git = yield* Git
    const kind: AgentReply = Option.isSome(commit)
      ? { _tag: "Fix", commit: yield* git.commit(commit.value) }
      : question
      ? { _tag: "Question" }
      : { _tag: "Note" }
    const { client, change } = yield* inSession
    yield* client.session.reply({
      params: { comment: CommentId.make(comment) },
      payload: { change, id: ReplyId.make(crypto.randomUUID()), body: text, reply: kind }
    }).pipe(
      Effect.catchTag("SessionEnded", sessionEnded),
      Effect.catchTag(["CommentNotFound", "CommentResolved"], () =>
        exitWith(new CommentClosed(), `no open comment ${comment} (unknown or resolved)`)),
      Effect.mapError((error) => error._tag === "ChangeMoved" || error._tag === "SessionOver" || error._tag === "CommentClosed" ? error : unreachable(error))
    )
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("Reply under a comment: --commit <sha> addressed it, --question asks (exit 5 unknown or resolved)"))

const status = Command.make(
  "status",
  {},
  Effect.fnUntraced(function*() {
    const { client } = yield* inSession
    const current = yield* client.session.status().pipe(Effect.mapError(unreachable))
    yield* Console.log(yield* Schema.encodeEffect(Schema.fromJsonString(SessionStatus))(current).pipe(Effect.orDie))
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("Print the session, head and comment counts as JSON"))

const close = Command.make(
  "close",
  {},
  Effect.fnUntraced(function*() {
    const { client, change } = yield* inSession
    yield* client.session.close({ payload: { change, id: EventId.make(crypto.randomUUID()), by: "agent" } }).pipe(
      Effect.mapError((error) => error._tag === "ChangeMoved" ? error : unreachable(error))
    )
    yield* Console.log("session closed")
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("End the session; the review stays as a normal local review"))

const stop = Command.make(
  "stop",
  {},
  Effect.fnUntraced(function*() {
    const stopped = yield* stopServer
    yield* Console.log(
      Option.isSome(stopped) ? `stopped the server on port ${stopped.value.port}` : "no server running"
    )
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("Stop this worktree's review server"))

const serve = Command.make(
  "serve",
  {
    base,
    port: Flag.Int("port").pipe(Flag.withDescription("Port to listen on (default: a free one)"), Flag.optional)
  },
  Effect.fnUntraced(function*({ base, port }) {
    const server = yield* serveForeground({
      baseRef: Option.getOrUndefined(base),
      port: Option.getOrUndefined(port)
    })
    yield* Console.log(`stackdiff serving ${server.baseRef} on http://127.0.0.1:${server.port}`)
    return yield* Effect.never
  }, inWorktree, Effect.scoped, reportFailures)
).pipe(Command.withDescription("Run the review server in the foreground (used by open)"))

Command.make("stackdiff").pipe(
  Command.withDescription("Review a branch's diff as a stack of chunks"),
  Command.withSubcommands([open, wait, reply, status, close, stop, serve]),
  Command.run({ version: packageJson.version }),
  Effect.provide(Layer.merge(BunServices.layer, oneLineErrors)),
  BunRuntime.runMain
)
