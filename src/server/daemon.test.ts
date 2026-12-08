import { assert, describe, it } from "@effect/vitest"
import { Option, Schema } from "effect"
import { logsToRemove, type ServerInfo, ServerInfoJson, whatToDo } from "./daemon"

const server: ServerInfo = { pid: 42, port: 5173, version: "1.0.0+3f2a9c1d0b4e", worktree: "/repo", base: "main" }
const wanted = { version: "1.0.0+3f2a9c1d0b4e", base: "main" }

describe("whatToDo", () => {
  const cases = [
    ["no info file", Option.none(), Option.none(), wanted, "Start"],
    ["info file but server unreachable", Option.some(server), Option.none(), wanted, "Start"],
    ["same version, build and base", Option.some(server), Option.some({ version: "1.0.0+3f2a9c1d0b4e" }), wanted, "Reuse"],
    ["other version", Option.some(server), Option.some({ version: "0.9.0+3f2a9c1d0b4e" }), wanted, "Restart"],
    ["same version, code changed since", Option.some(server), Option.some({ version: "1.0.0+77b49f6aca5e" }), wanted, "Restart"],
    ["a server older than build ids", Option.some(server), Option.some({ version: "1.0.0" }), wanted, "Restart"],
    ["other base", Option.some(server), Option.some({ version: "1.0.0+3f2a9c1d0b4e" }), { ...wanted, base: "HEAD~1" }, "Restart"]
  ] as const

  for (const [name, running, health, want, expected] of cases) {
    it(name, () => {
      assert.strictEqual(whatToDo(running, health, want)._tag, expected)
    })
  }
})

describe("ServerInfoJson", () => {
  it("round trips through the info file text", () => {
    const text = Schema.encodeSync(ServerInfoJson)(server)

    assert.deepStrictEqual(Schema.decodeUnknownSync(ServerInfoJson)(text), server)
  })

  it("rejects a file with a missing field", () => {
    assert.throws(() => Schema.decodeUnknownSync(ServerInfoJson)(JSON.stringify({ pid: 1, port: 2 })))
  })
})

describe("logsToRemove", () => {
  const day = 24 * 60 * 60 * 1000
  const now = 100 * day
  const file = (name: string, daysOld: number) => ({ name, modifiedAt: now - daysOld * day })

  const cases = [
    ["a running server's log, however old", [file("a.json", 1), file("a.log", 30)], []],
    ["a gone server's log from this week", [file("a.log", 3)], []],
    ["a gone server's log older than a week", [file("a.log", 8)], ["a.log"]],
    ["only the gone one of two", [file("a.json", 1), file("a.log", 30), file("b.log", 30)], ["b.log"]],
    ["never info, lock or other files", [file("a.json", 30), file("b.lock", 30), file("notes.txt", 30)], []]
  ] as const

  for (const [name, files, expected] of cases) {
    it(name, () => {
      assert.deepStrictEqual(logsToRemove(files, now), expected)
    })
  }
})
