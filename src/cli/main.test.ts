import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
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
  mkdirSync(join(repo, ".stackdiff"), { recursive: true })
  const file = join(repo, ".stackdiff", name)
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

  it("exits 0 and prints the session and the review's address for a plan that obeys the rules", () => {
    const result = stackdiff("open", "--no-browser", "--plan", writePlan("good.json", planOwning(["a.ts", "b.ts"])))

    expect([result.exitCode, result.stdout]).toEqual([
      0,
      expect.stringMatching(/^session s_\w+ · 1 chunk · opened in stackdiff\nhttp:\/\/127\.0\.0\.1:\d+\/\n$/)
    ])
    expect(stackdiff("close").exitCode).toBe(0)
  }, 30_000)
})

const serverPort = () => {
  const status = stackdiff("open", "--no-browser")
  return new URL(status.stdout.trim()).port
}

const post = async (path: string, body: unknown) => {
  const response = await fetch(`http://127.0.0.1:${serverPort()}/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  })
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`)
}

const waitInBackground = (...args: ReadonlyArray<string>) => {
  const child = Bun.spawn([process.execPath, cli, "wait", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" })
  return child.exited.then(async (exitCode) => ({ exitCode, stdout: await new Response(child.stdout).text() }))
}

const statusJson = () => JSON.parse(stackdiff("status").stdout)

const viewJson = async () => {
  const response = await fetch(`http://127.0.0.1:${serverPort()}/api/change/view`)
  const reader = response.body!.getReader()
  let text = ""
  while (!text.includes("\n\n")) text += new TextDecoder().decode((await reader.read()).value)
  await reader.cancel()
  return JSON.parse(text.split("\n").find((line) => line.startsWith("data:"))!.slice(5))
}

const approveEvery = async (change: { branch: string; base: string; head: string }) => {
  for (const chunk of (await viewJson()).chunks) await post("/review/approve", { change, chunk: chunk.id, hash: chunk.hash })
}

const untilAgent = async (status: string) => {
  while (statusJson().session?.status._tag !== status) await Bun.sleep(50)
}

const untilWaiting = () => untilAgent("Waiting")

describe("the agent loop (section 11)", () => {
  it("open -> wait -> comments -> reply --commit -> approved -> session over; timeout, a killed wait and close in the next one", async () => {
    const opened = stackdiff("open", "--no-browser", "--plan", writePlan("loop.json", planOwning(["a.ts", "b.ts"])))
    const [sessionLine] = opened.stdout.split("\n")
    expect([opened.exitCode, sessionLine]).toEqual([0, expect.stringMatching(/^session s_\w+ · 1 chunk · opened in stackdiff$/)])
    const session = sessionLine!.split(" ")[1]

    const head = git("rev-parse", "HEAD").stdout.trim()
    const change = { branch: "feature", base: "main", head }
    const firstWait = waitInBackground("--timeout", "60s")
    await untilWaiting()
    await post("/comments", {
      change,
      id: "c-loop",
      chunk: "greeting",
      path: "b.ts",
      range: { side: "new", start: 1, end: 1 },
      body: "Say it louder"
    })
    await post("/review/send", { change, id: "s-loop", summary: null })
    const sent = await firstWait
    expect([sent.exitCode, JSON.parse(sent.stdout)]).toEqual([0, {
      type: "review_comments",
      id: "s-loop",
      session,
      summary: null,
      comments: [{
        id: "c-loop",
        chunk: "greeting",
        file: "b.ts",
        side: "new",
        lines: "1",
        body: "Say it louder",
        code: ["export const hello = \"hello\""],
        replies: []
      }]
    }])

    writeFileSync(join(repo, "b.ts"), "export const hello = \"HELLO\"\n")
    git("commit", "--quiet", "--all", "--message", "louder")
    const fix = git("rev-parse", "HEAD").stdout.trim()
    const replied = stackdiff("reply", "c-loop", "--commit", fix.slice(0, 7), "Uppercased it")
    expect([replied.exitCode, replied.stderr]).toEqual([0, ""])
    expect(stackdiff("reply", "c-none", "Which one?").exitCode).toBe(5)
    expect(stackdiff("reply", "c-loop", "--commit", fix, "--question", "Both?").exitCode).toBe(1)
    const fromBase = stackdiff("reply", "c-loop", "--commit", git("rev-parse", "main").stdout.trim(), "Done")
    expect([fromBase.exitCode, fromBase.stderr]).toEqual([1, expect.stringContaining("is not a commit of this branch")])
    expect(stackdiff("reply", "c-loop", "--commit", fix.slice(0, 7), "Uppercased it").exitCode).toBe(0)
    expect((await viewJson()).comments[0].replies.map((reply: { body: string }) => reply.body)).toEqual(["Uppercased it"])
    expect(statusJson()).toEqual({
      session: { id: session, agent: "Claude Code", status: { _tag: "Working", comments: 1, messages: 0, since: expect.any(Number) } },
      head: fix,
      comments: { open: 0, sent: 0, addressed: 1 }
    })

    const secondWait = waitInBackground("--timeout", "60s")
    await untilWaiting()
    await approveEvery({ ...change, head: fix })
    const approved = await secondWait
    expect([approved.exitCode, JSON.parse(approved.stdout)]).toEqual([0, {
      type: "approved",
      id: `${session}-approved`,
      session,
      head: fix
    }])
    expect(stackdiff("wait").exitCode).toBe(4)

    const reopened = stackdiff("open", "--no-browser", "--plan", writePlan("loop.json", planOwning(["a.ts", "b.ts"])))
    expect(reopened.stdout.split(" ")[1]).not.toBe(session)
    expect(stackdiff("wait", "--timeout", "1s").exitCode).toBe(3)
    const killed = Bun.spawn([process.execPath, cli, "wait"], { cwd: repo })
    await untilWaiting()
    killed.kill()
    await untilAgent("Offline")
    expect(stackdiff("close").exitCode).toBe(0)
    expect(stackdiff("wait").exitCode).toBe(4)
  }, 60_000)

  it("wait outlives a server restart: it starts the server again and keeps listening", async () => {
    const opened = stackdiff("open", "--no-browser", "--plan", writePlan("restart.json", planOwning(["a.ts", "b.ts"])))
    const session = opened.stdout.split(" ")[1]
    const waiting = waitInBackground("--timeout", "60s")
    await untilWaiting()

    expect(stackdiff("stop").exitCode).toBe(0)
    await Bun.sleep(3_000)
    await untilWaiting()
    const head = git("rev-parse", "HEAD").stdout.trim()
    await approveEvery({ branch: "feature", base: "main", head })

    const heard = await waiting
    expect([heard.exitCode, JSON.parse(heard.stdout)]).toEqual([0, { type: "approved", id: `${session}-approved`, session, head }])
  }, 60_000)
})

describe("chat (S-10)", () => {
  it("wait prints a chat message, chat answers it into the chunk's chat, and an unknown message exits 6", async () => {
    const opened = stackdiff("open", "--no-browser", "--plan", writePlan("chat.json", planOwning(["a.ts", "b.ts"])))
    const session = opened.stdout.split(" ")[1]
    const head = git("rev-parse", "HEAD").stdout.trim()
    const waiting = waitInBackground("--timeout", "60s")
    await untilWaiting()
    await post("/chat", {
      change: { branch: "feature", base: "main", head },
      id: "m-chat",
      on: { _tag: "Chunk", id: "greeting" },
      body: "Why a const?"
    })

    const heard = await waiting
    expect([heard.exitCode, JSON.parse(heard.stdout)]).toEqual([0, {
      type: "chat",
      id: "m-chat",
      session,
      message: "m-chat",
      chunk: "greeting",
      body: "Why a const?"
    }])
    const answered = stackdiff("chat", "m-chat", "It never changes")
    expect([answered.exitCode, answered.stderr]).toEqual([0, ""])
    expect(stackdiff("chat", "m-none", "Which one?").exitCode).toBe(6)
    expect((await viewJson()).chat.map((entry: { author: { _tag: string }; body: string }) => [entry.author._tag, entry.body]))
      .toEqual([["You", "Why a const?"], ["Agent", "It never changes"]])
    expect(stackdiff("close").exitCode).toBe(0)
    expect(stackdiff("chat", "m-chat", "Late").exitCode).toBe(4)
  }, 60_000)
})

describe("stackdiff stack-tool", () => {
  it("prints the tool Auto picks, stores a choice, and goes back to auto", () => {
    const outputs = [stackdiff("stack-tool"), stackdiff("stack-tool", "graphite"), stackdiff("stack-tool", "auto")]
    const withoutReason = (stdout: string) => stdout.replace(/, [^)]*\)/, ")")

    expect(outputs.map((output) => [output.exitCode, withoutReason(output.stdout)])).toEqual([
      [0, "git (auto)\n"],
      [0, "graphite (set)\n"],
      [0, "git (auto)\n"]
    ])
  }, 30_000)

  it("refuses the old detect", () => {
    expect(stackdiff("stack-tool", "detect").exitCode).not.toBe(0)
  }, 30_000)
})
