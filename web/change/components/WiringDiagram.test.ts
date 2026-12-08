import { assert, describe, it } from "@effect/vitest"
import { ChunkId } from "../../../src/domain/ids"
import type { Wiring } from "../../../src/domain/plan"
import { toMermaid } from "./WiringDiagram"

const numbers = new Map([[ChunkId.make("write-batch"), "01"], [ChunkId.make("commit-draft"), "02"]])
const numberOf = (id: ChunkId) => numbers.get(id) ?? "not in the stack"

const wiring: Wiring = {
  nodes: [
    { id: "commit", kind: "chunk", chunk: ChunkId.make("commit-draft"), name: "commitDraft()", file: "commit.ts", note: "One transaction" },
    { id: "tx", kind: "outside", name: "FrameStore.transaction()" },
    { id: "flush", kind: "removed", chunk: ChunkId.make("gone"), name: "flushNow()", file: "flush.ts" }
  ],
  edges: [
    { from: "commit", to: "tx", label: "one transaction" },
    { from: "commit", to: "flush", label: "used to call" },
    { from: "tx", to: "commit" }
  ]
}

describe("toMermaid", () => {
  it("draws each node with its chunk number, name, file and note, classed by kind, and says when its chunk left the stack", () => {
    assert.strictEqual(
      toMermaid(wiring, numberOf),
      [
        "flowchart TD",
        "  n0[\"02  <b>commitDraft()</b>  commit.ts<br/>One transaction\"]:::chunk",
        "  n1[\"<b>FrameStore.transaction()</b>\"]:::outside",
        "  n2[\"not in the stack  <b>flushNow()</b>  flush.ts\"]:::removed",
        "  n0 -->|one transaction| n1",
        "  n0 -.->|used to call| n2",
        "  n1 --> n0"
      ].join("\n")
    )
  })

  it("escapes text that Mermaid would read as syntax", () => {
    const tricky: Wiring = {
      nodes: [
        { id: "a", kind: "outside", name: "load<T>()", note: "says \"hi\" #1" },
        { id: "b", kind: "outside", name: "b" }
      ],
      edges: [{ from: "a", to: "b", label: "a | b" }]
    }
    assert.deepStrictEqual(toMermaid(tricky, numberOf).split("\n").slice(1), [
      "  n0[\"<b>load#lt;T#gt;()</b><br/>says #quot;hi#quot; #35;1\"]:::outside",
      "  n1[\"<b>b</b>\"]:::outside",
      "  n0 -->|a #124; b| n1"
    ])
  })
})
