import { Clock, Effect, FileSystem, Option, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { closeSync, openSync } from "node:fs"
import { dirname, join } from "node:path"
import { Api } from "../api/Api"
import { hashText } from "../domain/hash"
import { Git, type GitError } from "../services/git/Git"
import { thisBuild } from "./build"

export const ServerInfo = Schema.Struct({
  pid: Schema.Int,
  port: Schema.Int,
  version: Schema.String,
  worktree: Schema.String,
  base: Schema.String
})
export type ServerInfo = typeof ServerInfo.Type

export const ServerInfoJson = Schema.fromJsonString(ServerInfo)

export class ServerStartTimeout extends Schema.TaggedError<ServerStartTimeout>()("ServerStartTimeout", {
  logFile: Schema.String
}) {}

type Plan =
  | { readonly _tag: "Reuse"; readonly server: ServerInfo }
  | { readonly _tag: "Start" }
  | { readonly _tag: "Restart"; readonly server: ServerInfo }

interface Health {
  readonly version: string
}

interface Wanted {
  readonly version: string
  readonly base: string
}

export const whatToDo = (running: Option.Option<ServerInfo>, health: Option.Option<Health>, wanted: Wanted): Plan => {
  if (Option.isNone(running) || Option.isNone(health)) return { _tag: "Start" }
  const server = running.value
  if (health.value.version !== wanted.version || server.base !== wanted.base) return { _tag: "Restart", server }
  return { _tag: "Reuse", server }
}

interface ServerFile {
  readonly name: string
  readonly modifiedAt: number
}

const keepLogsFor = 7 * 24 * 60 * 60 * 1000

const stemOf = (name: string) => name.slice(0, name.lastIndexOf("."))

export const logsToRemove = (files: ReadonlyArray<ServerFile>, now: number): ReadonlyArray<string> => {
  const running = new Set(files.filter((file) => file.name.endsWith(".json")).map((file) => stemOf(file.name)))
  return files
    .filter((file) => file.name.endsWith(".log") && !running.has(stemOf(file.name)))
    .filter((file) => now - file.modifiedAt > keepLogsFor)
    .map((file) => file.name)
}

const selfCommand = (args: ReadonlyArray<string>, options: ChildProcess.CommandOptions) =>
  ChildProcess.make(process.execPath, [...thisBuild.script, ...args], options)

interface ServerFiles {
  readonly worktree: string
  readonly info: string
  readonly log: string
  readonly lock: string
}

const serverFiles: Effect.Effect<ServerFiles, GitError, Git> = Effect.gen(function*() {
  const git = yield* Git
  const worktree = yield* git.worktreeRoot
  const stem = join(yield* git.commonDir, "stackdiff", "servers", hashText(worktree))
  return { worktree, info: `${stem}.json`, log: `${stem}.log`, lock: `${stem}.lock` }
})

const readServerInfo = (files: ServerFiles) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(files.info)).pipe(
    Effect.flatMap(Schema.decodeEffect(ServerInfoJson)),
    Effect.option
  )

const checkHealth = (port: number) =>
  Effect.gen(function*() {
    const client = yield* HttpApiClient.make(Api, { baseUrl: `http://127.0.0.1:${port}` })
    return yield* client.system.health()
  }).pipe(Effect.timeout("1 second"), Effect.option, Effect.provide(FetchHttpClient.layer))

const inspect = Effect.fnUntraced(function*(files: ServerFiles) {
  const running = yield* readServerInfo(files)
  const health = Option.isSome(running) ? yield* checkHealth(running.value.port) : Option.none()
  return { running, health }
})

const planFor = (files: ServerFiles, wanted: Wanted) =>
  Effect.map(inspect(files), ({ running, health }) => whatToDo(running, health, wanted))

const isAlive = (pid: number) =>
  Effect.try(() => process.kill(pid, 0)).pipe(Effect.as(true), Effect.orElseSucceed(() => false))

const terminate = Effect.fnUntraced(function*(pid: number) {
  yield* Effect.ignore(Effect.try(() => process.kill(pid, "SIGTERM")))
  while (yield* isAlive(pid)) yield* Effect.sleep("50 millis")
}, (effect, pid) =>
  Effect.timeoutOrElse(effect, {
    duration: "5 seconds",
    orElse: () => Effect.ignore(Effect.try(() => process.kill(pid, "SIGKILL")))
  }))

const removeInfo = (files: ServerFiles) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.remove(files.info, { force: true }))

const spawnServer = Effect.fnUntraced(function*(files: ServerFiles, base: string, port: Option.Option<number>) {
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  yield* fs.makeDirectory(dirname(files.log), { recursive: true })
  const log = yield* Effect.acquireRelease(
    Effect.sync(() => openSync(files.log, "a")),
    (fd) => Effect.sync(() => closeSync(fd))
  )
  const handle = yield* spawner.spawn(
    selfCommand(["serve", "--base", base, ...Option.match(port, { onNone: () => [], onSome: (port) => ["--port", String(port)] })], {
      cwd: files.worktree,
      detached: true,
      stdin: "ignore",
      stdout: log,
      stderr: log
    })
  )
  yield* handle.unref
}, Effect.scoped)

const removeOldLogs = Effect.fnUntraced(function*(files: ServerFiles) {
  const fs = yield* FileSystem.FileSystem
  const folder = dirname(files.log)
  const now = yield* Clock.currentTimeMillis
  const names = yield* fs.readDirectory(folder)
  const found = yield* Effect.forEach(names, (name) =>
    Effect.map(fs.stat(join(folder, name)), (info) => ({
      name,
      modifiedAt: Option.getOrElse(Option.map(info.mtime, (date) => date.getTime()), () => now)
    })))
  yield* Effect.forEach(logsToRemove(found, now), (name) => fs.remove(join(folder, name), { force: true }))
}, (effect) => Effect.ignore(effect))

const waitUntilServing = Effect.fnUntraced(function*(files: ServerFiles, wanted: Wanted) {
  while (true) {
    const plan = yield* planFor(files, wanted)
    if (plan._tag === "Reuse") return plan.server
    yield* Effect.sleep("100 millis")
  }
}, (effect, files) =>
  Effect.timeoutOrElse(effect, {
    duration: "10 seconds",
    orElse: () => Effect.fail(new ServerStartTimeout({ logFile: files.log }))
  }))

const lockHolder = (files: ServerFiles) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(files.lock)).pipe(
    Effect.map(Number),
    Effect.orElseSucceed(() => Number.NaN)
  )

const takeStartLock = Effect.fnUntraced(function*(files: ServerFiles) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.makeDirectory(dirname(files.lock), { recursive: true })
  while (true) {
    const taken = yield* fs.writeFileString(files.lock, String(process.pid), { flag: "wx" }).pipe(
      Effect.as(true),
      Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.succeed(false))
    )
    if (taken) return
    const holder = yield* lockHolder(files)
    if (Number.isInteger(holder) && !(yield* isAlive(holder))) yield* fs.remove(files.lock, { force: true })
    else yield* Effect.sleep("100 millis")
  }
}, (effect, files) =>
  Effect.timeoutOrElse(effect, {
    duration: "15 seconds",
    orElse: () => Effect.fail(new ServerStartTimeout({ logFile: files.log }))
  }))

const whileStarting = <A, E, R>(files: ServerFiles, start: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    takeStartLock(files),
    () => start,
    () => Effect.ignore(Effect.flatMap(FileSystem.FileSystem, (fs) => fs.remove(files.lock, { force: true })))
  )

export const ensureServer = Effect.fnUntraced(function*(requestedBase: Option.Option<string>) {
  const git = yield* Git
  const base = Option.isSome(requestedBase) ? requestedBase.value : yield* git.defaultBase
  yield* git.mergeBase(base)
  const files = yield* serverFiles
  const wanted = { version: thisBuild.version, base }
  const plan = yield* planFor(files, wanted)
  if (plan._tag === "Reuse") return plan.server
  return yield* whileStarting(files, Effect.gen(function*() {
    const now = yield* planFor(files, wanted)
    if (now._tag === "Reuse") return now.server
    if (now._tag === "Restart") yield* terminate(now.server.pid)
    yield* removeInfo(files)
    yield* removeOldLogs(files)
    yield* spawnServer(files, base, now._tag === "Restart" ? Option.some(now.server.port) : Option.none())
    return yield* waitUntilServing(files, wanted)
  }))
})

export const ensureServerKeepingBase = Effect.fnUntraced(function*(requestedBase: Option.Option<string>) {
  const last = yield* Effect.flatMap(serverFiles, readServerInfo)
  return yield* ensureServer(Option.orElse(requestedBase, () => Option.map(last, (server) => server.base)))
})

export const stopServer = Effect.gen(function*() {
  const files = yield* serverFiles
  const { running, health } = yield* inspect(files)
  const live = Option.isSome(health) ? running : Option.none<ServerInfo>()
  if (Option.isSome(live)) yield* terminate(live.value.pid)
  yield* removeInfo(files)
  return live
})

export const registerServer = Effect.fnUntraced(function*(server: Omit<ServerInfo, "worktree" | "version">) {
  const fs = yield* FileSystem.FileSystem
  const files = yield* serverFiles
  const json = yield* Schema.encodeEffect(ServerInfoJson)({
    ...server,
    worktree: files.worktree,
    version: thisBuild.version
  }).pipe(Effect.orDie)
  yield* fs.makeDirectory(dirname(files.info), { recursive: true })
  yield* Effect.acquireRelease(fs.writeFileString(files.info, json), () => Effect.ignore(removeInfo(files)))
})
