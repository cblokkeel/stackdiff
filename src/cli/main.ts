#!/usr/bin/env bun
import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Console, Data, Effect, Layer, Option, Runtime, Schema } from "effect"
import { CliError, CliOutput, Command, Flag } from "effect/cli"
import { FetchHttpClient } from "effect/http"
import type { ServeError } from "effect/http/HttpServerError"
import { HttpApiClient } from "effect/http-api"
import type { PlatformError } from "effect/PlatformError"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import packageJson from "../../package.json" with { type: "json" }
import { Api, type ChangeMoved } from "../api/Api"
import { PlanId } from "../domain/ids"
import { type Plan, PlanJson, PlanProblem } from "../domain/plan"
import { Git, type GitError, type NoBaseBranch } from "../services/git/Git"
import { ensureServer, type ServerInfo, type ServerStartTimeout, stopServer } from "../server/daemon"
import { serve as serveForeground } from "../server/main"

type Failure = GitError | NoBaseBranch | ServerStartTimeout | ServeError | PlatformError | ChangeMoved | PlanNotSent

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
  }
}

const reportFailures = Effect.mapError((error: Failure | PlanNotOpened) =>
  error._tag === "PlanNotOpened"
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

const sendPlan = Effect.fnUntraced(function*(server: ServerInfo, plan: Plan) {
  const git = yield* Git
  const change = { branch: yield* git.branch, base: server.base, head: yield* git.head }
  const client = yield* HttpApiClient.make(Api, { baseUrl: `http://127.0.0.1:${server.port}` })
  yield* client.change.plan({ payload: { change, id: PlanId.make(crypto.randomUUID()), plan } }).pipe(
    Effect.mapError((error) =>
      error._tag === "ChangeMoved" || error._tag === "PlanRefused" ? error : new PlanNotSent({ reason: error.message })
    ),
    Effect.catchTag("PlanRefused", ({ problems }) => refuse({ problems }))
  )
}, Effect.provide(FetchHttpClient.layer))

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
    if (plan !== undefined) yield* sendPlan(server, plan)
    const url = `http://127.0.0.1:${server.port}/`
    yield* Console.log(url)
    if (browser) yield* openBrowser(url)
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("Start this worktree's review server if needed and open it"))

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
  Command.withSubcommands([open, stop, serve]),
  Command.run({ version: packageJson.version }),
  Effect.provide(Layer.merge(BunServices.layer, oneLineErrors)),
  BunRuntime.runMain
)
