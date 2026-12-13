#!/usr/bin/env bun
import { BunRuntime, BunServices } from "@effect/platform-bun"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { Clock, Console, Data, Effect, FileSystem, Layer, Option, Runtime, Schedule, Schema } from "effect"
import { Argument, CliError, CliOutput, Command, Flag } from "effect/cli"
import { FetchHttpClient, HttpClientError } from "effect/http"
import type { ServeError } from "effect/http/HttpServerError"
import { HttpApiClient } from "effect/http-api"
import type { PlatformError } from "effect/PlatformError"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import packageJson from "../../package.json" with { type: "json" }
import { Api, type ChangeMoved, SessionStatus } from "../api/Api"
import type { ReplyKind } from "../domain/comments"
import { hashText } from "../domain/hash"
import { CommentId, EventId, MessageId, PlanId, PrNumber, ReplyId } from "../domain/ids"
import { type Plan, PlanJson, PlanProblem } from "../domain/plan"
import { SessionEventJson } from "../domain/session"
import { type PrActionFailed, StackToolSetting, toolFor } from "../domain/ship"
import { installFor, installLine, shortPath } from "../domain/skill"
import { Git, type GitError, type NoBaseBranch } from "../services/git/Git"
import { thisBuild } from "../server/build"
import {
  ensureServer,
  ensureServerKeepingBase,
  type ServerInfo,
  type ServerStartTimeout,
  stopServer
} from "../server/daemon"
import { serve as serveForeground } from "../server/main"

type Failure =
  | GitError
  | NoBaseBranch
  | ServerStartTimeout
  | ServeError
  | PlatformError
  | ChangeMoved
  | HttpClientError.HttpClientError
  | Schema.SchemaError
  | ReplyKindsClash
  | PrActionFailed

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
      return "the branch moved while stackdiff read it; run the command again"
    case "HttpClientError":
    case "SchemaError":
      return `could not reach the review server: ${error.message}`
    case "ReplyKindsClash":
      return "use --fixed or --question, not both"
    case "PrActionFailed":
      return `could not update the PR: ${error.reason}`
  }
}

const exitCodes = { planRefused: 2, timedOut: 3, sessionEnded: 4, commentClosed: 5, unknownMessage: 6, unknownPr: 7 } as const

class Stop extends Data.TaggedError("Stop")<{ readonly reason: keyof typeof exitCodes }> {
  override readonly [Runtime.errorExitCode] = exitCodes[this.reason]
  override readonly [Runtime.errorReported] = false
}

const stopWith = (reason: keyof typeof exitCodes, message: string) =>
  Console.error(`stackdiff: ${message}`).pipe(Effect.andThen(Effect.fail(new Stop({ reason }))))

const reportFailures = Effect.mapError((error: Failure | Stop) =>
  error._tag === "Stop" ? error : new CliError.UserError({ cause: error, userMessage: `stackdiff: ${describe(error)}` })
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

class ReplyKindsClash extends Data.TaggedError("ReplyKindsClash") {}

const PlanRefusal = Schema.Union([
  Schema.Struct({ malformed: Schema.String }),
  Schema.Struct({ problems: Schema.Array(PlanProblem) })
])

const refuse = (refusal: typeof PlanRefusal.Type) =>
  Schema.encodeEffect(Schema.fromJsonString(PlanRefusal))(refusal).pipe(
    Effect.orDie,
    Effect.flatMap(Console.log),
    Effect.andThen(Effect.fail(new Stop({ reason: "planRefused" })))
  )

const readPlan = (text: string) =>
  Schema.decodeEffect(PlanJson)(text).pipe(Effect.catch((error) => refuse({ malformed: error.message })))

const untimed: BunFetchRequestInit = { timeout: false }

const withoutFetchTimeout = Layer.provide(FetchHttpClient.layer, Layer.succeed(FetchHttpClient.RequestInit)(untimed))

const clientFor = (server: ServerInfo) =>
  HttpApiClient.make(Api, { baseUrl: `http://127.0.0.1:${server.port}` }).pipe(Effect.provide(withoutFetchTimeout))

const changeOf = Effect.fnUntraced(function*(server: ServerInfo) {
  const git = yield* Git
  return { branch: yield* git.branch, base: server.base }
})

const openSession = Effect.fnUntraced(function*(server: ServerInfo, plan: Plan) {
  const change = yield* changeOf(server)
  const client = yield* clientFor(server)
  yield* client.change.plan({ payload: { change, id: PlanId.make(crypto.randomUUID()), plan } }).pipe(
    Effect.catchTag("PlanRefused", ({ problems }) => refuse({ problems }))
  )
  return yield* client.session.open({ payload: { change, agent: plan.agent ?? "agent" } })
})

const connect = Effect.fnUntraced(function*(base: Option.Option<string>) {
  const server = yield* ensureServerKeepingBase(base)
  return { client: yield* clientFor(server), change: yield* changeOf(server) }
})

const sessionEnded = () => stopWith("sessionEnded", "the session has ended")

const sessionBase = Flag.String("base").pipe(
  Flag.withDescription("The base you gave open --plan, if any (default: the one the server last used)"),
  Flag.optional
)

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

const droppedConnection = (error: unknown) =>
  HttpClientError.isHttpClientError(error) && error.reason._tag === "TransportError"

const waitUntil = Effect.fnUntraced(function*(base: Option.Option<string>, deadline: number) {
  const { client, change } = yield* connect(base)
  const timeout = deadline - (yield* Clock.currentTimeMillis)
  if (timeout <= 0) return { events: [] }
  return yield* client.session.wait({ payload: { change, timeout } })
})

const wait = Command.make(
  "wait",
  {
    base: sessionBase,
    timeout: Flag.String("timeout").pipe(
      Flag.withDescription("Give up after this long: 90s, 30m, 2h (exit 3)"),
      Flag.withDefault("30m"),
      Flag.filterMap(millisOf, (text) => `write the timeout as 90s, 30m or 2h, not ${text}`)
    )
  },
  Effect.fnUntraced(function*({ base, timeout }) {
    const deadline = (yield* Clock.currentTimeMillis) + timeout
    const { events } = yield* waitUntil(base, deadline).pipe(
      Effect.retry({ while: droppedConnection, schedule: Schedule.exponential("250 millis"), times: 6 }),
      Effect.catchTag("SessionEnded", sessionEnded)
    )
    if (events.length === 0) return yield* stopWith("timedOut", "wait timed out")
    for (const event of events) yield* Console.log(yield* Schema.encodeEffect(SessionEventJson)(event).pipe(Effect.orDie))
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("Block until the reviewer sends something, print it as JSON lines (exit 3 timeout, 4 ended)"))

const reply = Command.make(
  "reply",
  {
    base: sessionBase,
    comment: Argument.String("comment").pipe(Argument.withDescription("The comment's id, from the event")),
    text: Argument.String("text").pipe(Argument.withDescription("Your reply")),
    fixed: Flag.Boolean("fixed").pipe(
      Flag.withDescription("You changed the code for it: marks it Addressed"),
      Flag.withDefault(false)
    ),
    question: Flag.Boolean("question").pipe(
      Flag.withDescription("Ask the reviewer; their answer comes back through wait"),
      Flag.withDefault(false)
    )
  },
  Effect.fnUntraced(function*({ base, comment, text, fixed, question }) {
    if (fixed && question) {
      return yield* new ReplyKindsClash()
    }
    const { client, change } = yield* connect(base)
    const kind: ReplyKind = fixed ? "fix" : question ? "question" : "note"
    const id = ReplyId.make(`r-${hashText(JSON.stringify([comment, kind, text])).slice(0, 16)}`)
    yield* client.session.reply({
      params: { comment: CommentId.make(comment) },
      payload: { change, id, body: text, kind }
    }).pipe(
      Effect.catchTag("SessionEnded", sessionEnded),
      Effect.catchTag(["CommentNotFound", "CommentResolved"], () =>
        stopWith("commentClosed", `no open comment ${comment} (unknown or resolved)`))
    )
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("Reply under a comment: --fixed you changed the code for it, --question asks (exit 5 unknown or resolved)"))

const chat = Command.make(
  "chat",
  {
    base: sessionBase,
    message: Argument.String("message").pipe(Argument.withDescription("The chat message's id, from the event")),
    text: Argument.String("text").pipe(Argument.withDescription("Your answer"))
  },
  Effect.fnUntraced(function*({ base, message, text }) {
    const { client, change } = yield* connect(base)
    const id = MessageId.make(`a-${hashText(JSON.stringify([message, text])).slice(0, 16)}`)
    yield* client.session.chat({ params: { message: MessageId.make(message) }, payload: { change, id, body: text } }).pipe(
      Effect.catchTag("SessionEnded", sessionEnded),
      Effect.catchTag("MessageNotFound", () => stopWith("unknownMessage", `no chat message ${message}`))
    )
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("Answer the reviewer's chat message; it shows in that chunk's chat (exit 6 unknown message)"))

const describePr = Command.make(
  "describe",
  {
    base: sessionBase,
    number: Argument.Int("pr").pipe(Argument.withDescription("The PR's number, from the event")),
    text: Argument.String("text").pipe(Argument.withDescription("The PR description, in Markdown"))
  },
  Effect.fnUntraced(function*({ base, number, text }) {
    const { client, change } = yield* connect(base)
    yield* client.session.describe({ params: { number: PrNumber.make(number) }, payload: { change, body: text } }).pipe(
      Effect.catchTag("PrNotFound", () => stopWith("unknownPr", `no PR #${number} in this review`))
    )
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("Write a PR's description on GitHub (exit 7 unknown PR)"))

const status = Command.make(
  "status",
  { base: sessionBase },
  Effect.fnUntraced(function*({ base }) {
    const { client } = yield* connect(base)
    const current = yield* client.session.status()
    yield* Console.log(yield* Schema.encodeEffect(Schema.fromJsonString(SessionStatus))(current).pipe(Effect.orDie))
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("Print the session, head and comment counts as JSON"))

const close = Command.make(
  "close",
  { base: sessionBase },
  Effect.fnUntraced(function*({ base }) {
    const { client, change } = yield* connect(base)
    yield* client.session.close({ payload: { change, id: EventId.make(crypto.randomUUID()) } })
    yield* Console.log("session closed")
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("End the session; the review stays as a normal local review"))

const stackTool = Command.make(
  "stack-tool",
  {
    setting: Argument.Literals("setting", StackToolSetting.literals).pipe(
      Argument.withDescription("auto, graphite, gh-stack or git; leave out to print the current one"),
      Argument.optional
    )
  },
  Effect.fnUntraced(function*({ setting }) {
    const { client } = yield* connect(Option.none())
    const view = Option.isSome(setting)
      ? yield* client.prs.setStackTool({ payload: { tool: setting.value } })
      : yield* client.prs.shipSettings()
    const { tool, readiness } = toolFor(view.settings.tool, view)
    const blocked = readiness._tag === "Blocked" ? `, ${readiness.reason}` : ""
    yield* Console.log(`${tool} (${view.settings.tool === "auto" ? "auto" : "set"}${blocked})`)
  }, inWorktree, reportFailures)
).pipe(Command.withDescription("Print or set the tool PRs are opened with: auto, graphite, gh-stack or git"))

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

const skillText = Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(join(thisBuild.skillDirectory, "SKILL.md")))

const foundAt = Effect.fnUntraced(function*(target: string) {
  const fs = yield* FileSystem.FileSystem
  const info = yield* fs.lstat(target).pipe(Effect.option)
  if (Option.isNone(info)) return { _tag: "Missing" } as const
  if (info.value.type === "Directory") return { _tag: "Directory" } as const
  if (info.value.type === "SymbolicLink") return { _tag: "Symlink", to: yield* fs.readLink(target) } as const
  return { _tag: "Other" } as const
})

const copySkill = Effect.fnUntraced(function*(target: string) {
  const fs = yield* FileSystem.FileSystem
  for (const file of yield* thisBuild.skillFiles) {
    const into = join(target, file)
    yield* fs.makeDirectory(dirname(into), { recursive: true })
    yield* fs.writeFile(into, yield* fs.readFile(join(thisBuild.skillDirectory, file)))
  }
})

const installSkill = Effect.fnUntraced(function*(folders: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  for (const folder of folders) {
    const target = join(folder, "stackdiff")
    const install = installFor(yield* foundAt(target))
    if (install._tag === "Update") yield* fs.remove(target, { recursive: true })
    if (install._tag !== "Skip") yield* copySkill(target)
    yield* Console.log(installLine(shortPath(homedir(), target), install))
  }
})

const skillInstall = Command.make(
  "install",
  {},
  () => installSkill([join(homedir(), ".agents", "skills"), join(homedir(), ".claude", "skills")]).pipe(reportFailures)
).pipe(Command.withDescription("Write the skill to ~/.agents/skills/stackdiff and ~/.claude/skills/stackdiff"))

const skill = Command.make(
  "skill",
  {
    to: Flag.Directory("to").pipe(
      Flag.withDescription("Write the skill into <dir>/stackdiff instead of printing it"),
      Flag.optional
    )
  },
  Effect.fnUntraced(function*({ to }) {
    if (Option.isSome(to)) return yield* installSkill([to.value])
    yield* Console.log((yield* skillText).trimEnd())
  }, reportFailures)
).pipe(
  Command.withDescription("Print the agent skill for this version of stackdiff, or write it with --to or install"),
  Command.withSubcommands([skillInstall])
)

const serve = Command.make(
  "serve",
  {
    base,
    port: Flag.Int("port").pipe(Flag.withDescription("Port to listen on, or a free one when it is taken"), Flag.optional)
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
  Command.withSubcommands([open, wait, reply, chat, describePr, status, close, stackTool, skill, stop, serve]),
  Command.run({ version: packageJson.version }),
  Effect.provide(Layer.merge(BunServices.layer, oneLineErrors)),
  BunRuntime.runMain
)
