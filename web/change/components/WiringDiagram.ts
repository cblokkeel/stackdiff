import { mount } from "pele"
import { Effect, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"
import type { ChunkId } from "../../../src/domain/ids"
import type { Wiring, WiringNode } from "../../../src/domain/plan"
import "./WiringDiagram.css"

const entities: ReadonlyArray<readonly [string, string]> = [["#", "#35;"], ["\"", "#quot;"], ["<", "#lt;"], [">", "#gt;"]]

const escape = (text: string) => entities.reduce((escaped, [plain, entity]) => escaped.replaceAll(plain, entity), text)

const labelOf = (node: WiringNode, numberOf: (chunk: ChunkId) => string | null) => {
  const num = node.chunk === undefined ? null : numberOf(node.chunk)
  const head = [num, `<b>${escape(node.name)}</b>`, node.file === undefined ? null : escape(node.file)]
    .filter((part) => part !== null)
    .join("  ")
  return node.note === undefined || node.note === "" ? head : `${head}<br/>${escape(node.note)}`
}

export const toMermaid = (wiring: Wiring, numberOf: (chunk: ChunkId) => string | null): string => {
  const ids = new Map(wiring.nodes.map((node, index) => [node.id, `n${index}`]))
  const removed = new Set(wiring.nodes.filter((node) => node.kind === "removed").map((node) => node.id))
  const nodes = wiring.nodes.map((node) => `  ${ids.get(node.id)}["${labelOf(node, numberOf)}"]:::${node.kind}`)
  const edges = wiring.edges.map((edge) => {
    const arrow = removed.has(edge.from) || removed.has(edge.to) ? "-.->" : "-->"
    const label = edge.label === undefined || edge.label === "" ? "" : `|${escape(edge.label).replaceAll("|", "#124;")}|`
    return `  ${ids.get(edge.from)} ${arrow}${label} ${ids.get(edge.to)}`
  })
  return ["flowchart TD", ...nodes, ...edges].join("\n")
}

export const DrawWiring = Mount.make("DrawWiring", { args: { source: Schema.String } }, (node: HTMLElement, { source }, changes) =>
  Effect.acquireRelease(
    Effect.sync(() => mount(node, source, { fontSize: 12 })),
    (diagram) => Effect.sync(() => diagram.destroy())
  ).pipe(
    Effect.flatMap((diagram) => Stream.runForEach(changes, (next) => Effect.sync(() => diagram.update(next.source)))),
    Effect.as(Component.noop)
  ))
