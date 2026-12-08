import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const cli = fileURLToPath(new URL("./main.ts", import.meta.url))

let repo = ""

const run = (command: string, args: ReadonlyArray<string>) => {
  const result = Bun.spawnSync([command, ...args], { cwd: repo })
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
}

const git = (...args: ReadonlyArray<string>) =>
  run("git", ["-c", "user.name=test", "-c", "user.email=test@stackdiff.invalid", "-c", "commit.gpgsign=false", ...args])

const stackdiff = (...args: ReadonlyArray<string>) => run(process.execPath, [cli, ...args])

const writePlan = (name: string, plan: unknown) => {
  const file = join(repo, name)
  writeFileSync(file, typeof plan === "string" ? plan : JSON.stringify(plan))
  return file
}

const planOwning = (paths: ReadonlyArray<string>) => ({
  agent: "Claude Code",
  chunks: [{ id: "greeting", title: "Say hello", summary: "Adds a greeting.\nStands alone.", owns: paths.map((path) => ({ path })) }]
})

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "stackdiff-cli-"))
  git("init", "--quiet", "--initial-branch", "main")
  writeFileSync(join(repo, "a.ts"), "export const a = 1\n")
  git("add", "--all")
  git("commit", "--quiet", "--message", "start")
  git("switch", "--quiet", "--create", "feature")
  writeFileSync(join(repo, "a.ts"), "export const a = 2\n")
  writeFileSync(join(repo, "b.ts"), "export const hello = \"hello\"\n")
  git("add", "a.ts", "b.ts")
  git("commit", "--quiet", "--message", "change")
})

afterAll(() => {
  stackdiff("stop")
  rmSync(repo, { recursive: true, force: true })
})

describe("stackdiff open --plan (S-34, S-35)", () => {
  it("exits 2 with the parse error as JSON for a malformed plan", () => {
    const result = stackdiff("open", "--no-browser", "--plan", writePlan("malformed.json", "{\"chunks\": []}"))

    expect([result.exitCode, Object.keys(JSON.parse(result.stdout))]).toEqual([2, ["malformed"]])
  })

  it("exits 2 with the hunks no chunk owns as JSON", () => {
    const result = stackdiff("open", "--no-browser", "--plan", writePlan("bad.json", planOwning(["b.ts"])))

    expect([result.exitCode, JSON.parse(result.stdout)]).toEqual([2, {
      problems: [{ _tag: "Unowned", path: "a.ts", hunk: "@@ -1,1 +1,1 @@", new: ["1"], old: ["1"] }]
    }])
  }, 30_000)

  it("exits 0 and prints the review's address for a plan that obeys the rules", () => {
    const result = stackdiff("open", "--no-browser", "--plan", writePlan("good.json", planOwning(["a.ts", "b.ts"])))

    expect([result.exitCode, result.stdout]).toEqual([0, expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/\n$/)])
  }, 30_000)
})
