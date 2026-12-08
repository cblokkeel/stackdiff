import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

type Files = Record<string, string>

const unchanged: Files = {
  "package.json": `{
  "name": "frames",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "vitest run"
  }
}
`,
  "README.md": `# frames

Stores rendered frames for the canvas.
`
}

const mainFiles: Files = {
  ...unchanged,
  "src/util/clock.ts": `export const now = (): number => performance.now()

export const elapsedSince = (start: number): number => now() - start
`,
  "src/frames/types.ts": `export type FrameId = string & { readonly __brand: "FrameId" }

export interface Frame {
  readonly id: FrameId
  readonly layer: number
  readonly width: number
  readonly height: number
  readonly pixels: Uint8Array
}

export interface FrameStore {
  put(frame: Frame): void
  delete(id: FrameId): void
}
`,
  "src/frames/flush.ts": `import type { Frame, FrameStore } from "./types"

export function flushNow(store: FrameStore, frames: ReadonlyArray<Frame>): void {
  for (const frame of sortByLayer(frames)) {
    store.put(frame)
  }
}

export function sortByLayer(frames: ReadonlyArray<Frame>): Array<Frame> {
  return [...frames].sort((a, b) => a.layer - b.layer)
}

export function framesOnLayer(frames: ReadonlyArray<Frame>, layer: number): Array<Frame> {
  return frames.filter((frame) => frame.layer === layer)
}

export function layerCount(frames: ReadonlyArray<Frame>): number {
  return new Set(frames.map((frame) => frame.layer)).size
}
`,
  "src/frames/legacyFlush.ts": `import type { Frame, FrameStore } from "./types"

export function legacyFlush(store: FrameStore, frames: ReadonlyArray<Frame>, delayMs = 16): void {
  frames.forEach((frame, index) => {
    setTimeout(() => store.put(frame), index * delayMs)
  })
}
`,
  "src/frames/writer.ts": `import { now } from "../util/clock"
import { flushNow } from "./flush"
import type { Frame, FrameId, FrameStore } from "./types"

export interface FrameWriterOptions {
  readonly maxPending: number
  readonly onError: (error: unknown) => void
}

export class FrameWriter {
  private pending = new Map<FrameId, Frame>()
  private lastWriteAt = 0

  constructor(
    private readonly store: FrameStore,
    private readonly options: FrameWriterOptions
  ) {}

  write(frame: Frame): void {
    this.pending.set(frame.id, frame)
    this.lastWriteAt = now()
    if (this.pending.size >= this.options.maxPending) {
      this.flush()
    }
  }

  remove(id: FrameId): void {
    this.pending.delete(id)
    this.store.delete(id)
  }

  has(id: FrameId): boolean {
    return this.pending.has(id)
  }

  get size(): number {
    return this.pending.size
  }

  idleFor(): number {
    return now() - this.lastWriteAt
  }

  pendingIds(): Array<FrameId> {
    return [...this.pending.keys()]
  }

  topLayer(): number {
    let top = 0
    for (const frame of this.pending.values()) {
      top = Math.max(top, frame.layer)
    }
    return top
  }

  close(): void {
    this.flush()
  }

  private flush(): void {
    try {
      flushNow(this.store, [...this.pending.values()])
      this.pending.clear()
    } catch (error) {
      this.options.onError(error)
    }
  }
}
`,
  "docs/frames.md": `# Frames

The frame writer keeps frames in memory and writes them to the store.

## Writing

Call writer.write(frame). When more than maxPending frames wait, the writer calls flushNow, which puts each frame in the store one by one.

## Closing

Call writer.close() to flush what is left.

## Legacy flush

legacyFlush spreads writes over animation frames. Use it only for the old canvas renderer.
`
}

const featureFiles: Files = {
  ...unchanged,
  "src/shared/clock.ts": mainFiles["src/util/clock.ts"]!,
  "src/frames/types.ts": `export type FrameId = string & { readonly __brand: "FrameId" }

export interface Frame {
  readonly id: FrameId
  readonly layer: number
  readonly width: number
  readonly height: number
  readonly pixels: Uint8Array
}

export interface FrameTransaction {
  put(frame: Frame): void
}

export interface FrameStore {
  put(frame: Frame): void
  delete(id: FrameId): void
  transaction(run: (tx: FrameTransaction) => Promise<void>): Promise<void>
}
`,
  "src/frames/batch.ts": `import type { Frame, FrameId } from "./types"

export interface WriteBatch {
  readonly frames: ReadonlyArray<Frame>
  readonly createdAt: number
}

export class InvalidBatch extends Error {
  constructor(readonly frameId: FrameId, reason: string) {
    super(reason)
  }
}

export const emptyBatch = (createdAt = Date.now()): WriteBatch => ({ frames: [], createdAt })

export function enqueue(batch: WriteBatch, frame: Frame): WriteBatch {
  const others = batch.frames.filter((queued) => queued.id !== frame.id)
  return { ...batch, frames: [...others, frame] }
}

export function withoutFrame(batch: WriteBatch, id: FrameId): WriteBatch {
  return { ...batch, frames: batch.frames.filter((frame) => frame.id !== id) }
}

export function validate(batch: WriteBatch): void {
  for (const frame of batch.frames) {
    if (frame.width <= 0 || frame.height <= 0) {
      throw new InvalidBatch(frame.id, "A frame in a write batch must have a positive width and height before it can be committed, otherwise the renderer allocates an empty layer and draws every later frame on that layer at the wrong offset")
    }
    if (frame.layer < 0) {
      throw new InvalidBatch(frame.id, "layer must not be negative")
    }
  }
}
`,
  "src/frames/commit.ts": `import { validate, type WriteBatch } from "./batch"
import type { Frame, FrameStore } from "./types"

export async function commitDraft(store: FrameStore, batch: WriteBatch): Promise<void> {
  validate(batch)
  await store.transaction(async (tx) => {
    for (const frame of sortByLayer(batch.frames)) {
      tx.put(frame)
    }
  })
}

export function sortByLayer(frames: ReadonlyArray<Frame>): Array<Frame> {
  return [...frames].sort((a, b) => a.layer - b.layer)
}

export function framesOnLayer(frames: ReadonlyArray<Frame>, layer: number): Array<Frame> {
  return frames.filter((frame) => frame.layer === layer)
}

export function layerCount(frames: ReadonlyArray<Frame>): number {
  return new Set(frames.map((frame) => frame.layer)).size
}
`,
  "src/frames/retry/policy/retryCommit.ts": `export interface RetryOptions {
  readonly maxAttempts: number
  readonly baseDelayMs?: number
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function retryCommit(commit: () => Promise<void>, options: RetryOptions): Promise<void> {
  const baseDelayMs = options.baseDelayMs ?? 50
  for (let attempt = 1; ; attempt++) {
    try {
      return await commit()
    } catch (error) {
      if (attempt >= options.maxAttempts) throw error
      await sleep(baseDelayMs * 2 ** (attempt - 1))
    }
  }
}
`,
  "src/frames/writer.ts": `import { now } from "../shared/clock"
import { emptyBatch, enqueue } from "./batch"
import { commitDraft } from "./commit"
import { retryCommit } from "./retry/policy/retryCommit"
import type { Frame, FrameId, FrameStore } from "./types"

export interface FrameWriterOptions {
  readonly maxPending: number
  readonly maxAttempts: number
  readonly onError: (error: unknown) => void
}

export class FrameWriter {
  private pending = new Map<FrameId, Frame>()
  private lastWriteAt = 0

  constructor(
    private readonly store: FrameStore,
    private readonly options: FrameWriterOptions
  ) {}

  async write(frame: Frame): Promise<void> {
    this.pending.set(frame.id, frame)
    this.lastWriteAt = now()
    if (this.pending.size >= this.options.maxPending) {
      await this.commit()
    }
  }

  remove(id: FrameId): void {
    this.pending.delete(id)
    this.store.delete(id)
  }

  has(id: FrameId): boolean {
    return this.pending.has(id)
  }

  get size(): number {
    return this.pending.size
  }

  idleFor(): number {
    return now() - this.lastWriteAt
  }

  pendingIds(): Array<FrameId> {
    return [...this.pending.keys()]
  }

  topLayer(): number {
    let top = 0
    for (const frame of this.pending.values()) {
      top = Math.max(top, frame.layer)
    }
    return top
  }

  async close(): Promise<void> {
    await this.commit()
  }

  private async commit(): Promise<void> {
    const batch = [...this.pending.values()].reduce(enqueue, emptyBatch())
    this.pending.clear()
    try {
      await retryCommit(() => commitDraft(this.store, batch), { maxAttempts: this.options.maxAttempts })
    } catch (error) {
      this.options.onError(error)
    }
  }
}
`,
  "test/frames/batch.test.ts": `import { describe, expect, it } from "vitest"
import { emptyBatch, enqueue, InvalidBatch, validate, withoutFrame } from "../../src/frames/batch"
import type { Frame, FrameId } from "../../src/frames/types"

const frame = (id: string, overrides: Partial<Frame> = {}): Frame => ({
  id: id as FrameId,
  layer: 0,
  width: 10,
  height: 10,
  pixels: new Uint8Array(400),
  ...overrides
})

describe("WriteBatch", () => {
  it("keeps only the latest write for a frame", () => {
    const batch = enqueue(enqueue(emptyBatch(0), frame("a", { layer: 1 })), frame("a", { layer: 2 }))
    expect(batch.frames.map((queued) => queued.layer)).toEqual([2])
  })

  it("drops a removed frame", () => {
    const batch = withoutFrame(enqueue(emptyBatch(0), frame("a")), "a" as FrameId)
    expect(batch.frames).toEqual([])
  })

  it("rejects a frame with no area", () => {
    expect(() => validate(enqueue(emptyBatch(0), frame("a", { width: 0 })))).toThrow(InvalidBatch)
  })
})
`,
  "docs/frames.md": `# Frames

The frame writer queues frames in a write batch and commits the batch to the store in one transaction.

## Writing

Call await writer.write(frame). When maxPending frames wait, the writer checks the batch with validate and commits it with commitDraft. A failed commit is retried up to maxAttempts times with a growing delay (see retryCommit).

## Closing

Call await writer.close() to commit what is left.
`
}

const pickDirectory = (requested: string | undefined) => {
  if (requested === undefined) return mkdtempSync(join(tmpdir(), "stackdiff-fixture-"))
  const directory = resolve(requested)
  if (existsSync(directory) && readdirSync(directory).length > 0) {
    console.error(`${directory} is not empty, pick a new or empty folder`)
    process.exit(1)
  }
  mkdirSync(directory, { recursive: true })
  return directory
}

const directory = pickDirectory(process.argv[2])

const git = (...args: Array<string>) => {
  const identity = ["-c", "user.name=stackdiff fixture", "-c", "user.email=fixture@stackdiff.invalid"]
  const result = Bun.spawnSync(["git", ...identity, "-c", "commit.gpgsign=false", ...args], { cwd: directory })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`)
}

const writeFiles = (files: Files) => {
  for (const [path, content] of Object.entries(files)) {
    const file = join(directory, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
}

git("init", "--quiet", "--initial-branch", "main")
writeFiles(mainFiles)
git("add", "--all")
git("commit", "--quiet", "--message", "Write frames one by one")

git("switch", "--quiet", "--create", "feature")
git("rm", "--quiet", ...Object.keys(mainFiles).filter((path) => !(path in featureFiles)))
writeFiles(featureFiles)
git("add", "--all")
git("commit", "--quiet", "--message", "Batch frame writes behind a single commit")

console.log(`Created a fixture repo in ${directory}
The "feature" branch is checked out, one commit ahead of "main".

Try it:
  cd ${directory} && stackdiff open`)
