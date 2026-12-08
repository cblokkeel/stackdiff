import { BunServices } from "@effect/platform-bun"
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "../services/git/Git"
import { ensureServer, stopServer } from "./daemon"

let repo = ""

const git = (...args: ReadonlyArray<string>) =>
  Bun.spawnSync(["git", "-c", "user.name=test", "-c", "user.email=test@stackdiff.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd: repo
  })

const inRepo = <A, E>(effect: Effect.Effect<A, E, Git | BunServices.BunServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(Layer.merge(Git.layerAt(repo), BunServices.layer))))

const serverLogs = () => {
  const servers = join(repo, ".git", "stackdiff", "servers")
  return readdirSync(servers).filter((name) => name.endsWith(".log")).map((name) => readFileSync(join(servers, name), "utf8"))
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "stackdiff-race-"))
  git("init", "--quiet", "--initial-branch", "main")
  writeFileSync(join(repo, "a.ts"), "export const a = 1\n")
  git("add", "--all")
  git("commit", "--quiet", "--message", "start")
})

afterAll(async () => {
  await inRepo(stopServer)
  rmSync(repo, { recursive: true, force: true })
})

describe("ensureServer", () => {
  it("starts one server when two commands start it at the same moment", async () => {
    const [first, second] = await inRepo(
      Effect.all([ensureServer(Option.none()), ensureServer(Option.none())], { concurrency: 2 })
    )

    const started = serverLogs().join("").split("\n").filter((line) => line.startsWith("stackdiff serving"))
    expect([first?.pid === second?.pid, started.length]).toEqual([true, 1])
  }, 30_000)
})
