import { assert, describe, it } from "@effect/vitest"
import { Option, Schema } from "effect"
import { type ServerInfo, ServerInfoJson, whatToDo } from "./daemon"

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
