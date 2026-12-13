import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlCommand } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import type { LineRange } from "../../../src/domain/comments"
import { Modified } from "../../../src/domain/diff"
import { ChunkId, CommitSha, ContentHash, FilePath } from "../../../src/domain/ids"
import type { ChangeView } from "../../../src/domain/view"
import { ChunkDiffNoDeps, maxSkeletonRows, RenderDiff, skeletonRows, WatchFileAtTop } from "./ChunkDiff"
import { CommentComposer, CommentComposerEvents } from "./CommentComposer"
import { FileFocus, FileFocusMessage } from "./FileFocus"
import { JumpTo } from "./JumpTo"
import { ScrollIntoView } from "./Rail"
import { commentAt, commitChunk, commitPath, openAt } from "./testComments"

const props = {
  chunk: ChunkId.make("file:a.ts"),
  hash: ContentHash.make("hash-a"),
  head: CommitSha.make("a1c9e2f"),
  since: null,
  shown: null,
  layout: "unified",
  whitespace: "hide"
} as const

const file = Modified.make({
  path: commitPath,
  hunks: [{
    oldStart: 1,
    oldLines: 2,
    newStart: 1,
    newLines: 3,
    section: "",
    lines: [
      { kind: "context", text: "const draft = load()" },
      { kind: "del", text: "save(draft)" },
      { kind: "add", text: "if (stale) {" },
      { kind: "add", text: "  throw new VersionConflict()" }
    ]
  }]
})

const chunkFile = {
  file,
  oldText: "const draft = load()\nsave(draft)\n",
  newText: "const draft = load()\nif (stale) {\n  throw new VersionConflict()\n"
}

const viewWith = (comments: ChangeView["comments"]): ChangeView => ({
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head: CommitSha.make("a1c9e2f"),
  untracked: [],
  chunker: { _tag: "PerFile" },
  overview: null,
  chunks: [],
  totals: { files: 1, adds: 2, dels: 1 },
  progress: { approved: 0, total: 1 },
  comments,
  unsent: 0,
  chat: [],
  session: null,
  prs: [],
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "show" },
  lastVisit: null
})

const onCommit = { ...props, chunk: commitChunk, whitespace: "show" } as const

const rendered = (
  annotations: ReadonlyArray<{ side: "additions" | "deletions"; lineNumber: number }>,
  selection: LineRange | null = null,
  reveal: LineRange | null = null,
  jump = 0
) =>
  RenderDiff({ file: chunkFile, layout: "unified", selectable: true, annotations, selection, reveal, jump })

const childKeys = (node: Locator.Node) =>
  (node.children ?? []).flatMap((child) => "key" in child && typeof child.key === "string" ? [child.key] : [])

describe("ChunkDiff", () => {
  it.effect("says when a chunk's changes are all whitespace and whitespace is hidden (S-12)", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, props)
      s.keepPending("change").loaded("files", [])
        .expect(Locator.className("chunk-diff-note")).toHaveText("Only whitespace changed in this chunk.")
    }))

  it.effect("says when only whitespace changed since your review", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, { ...props, since: CommitSha.make("old") })
      s.keepPending("change").loaded("files", [])
        .expect(Locator.className("chunk-diff-note")).toHaveText("Only whitespace changed since your review.")
    }))

  it.effect("tags a file git does not track yet as untracked", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      s.loaded("files", [chunkFile]).loaded("change", { ...viewWith([]), untracked: [commitPath] })
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([]))
        .expect(Locator.className("tag")).toHaveText("untracked")
    }))

  it.effect("hides a file's diff when you click its header, keeps the header in view, and shows the diff on the next click", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      const header = HtmlLocator.role("button", { name: new RegExp(commitPath) })
      s.loaded("files", [chunkFile]).loaded("change", viewWith([]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([]))
        .click(header)
        .expectMount(ScrollIntoView())
        .expect(Locator.className("chunk-file-diff")).toHaveAttribute("hidden", "hidden")
        .expect(header).toHaveAttribute("aria-expanded", "false")
        .click(header)
        .expect(Locator.attr("hidden")).toHaveCount(0)
        .expect(header).toHaveAttribute("aria-expanded", "true")
    }))

  it.effect("shows an open comment under the last line of its range, in pierre's slot for that line", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      s.loaded("files", [chunkFile]).loaded("change", viewWith([openAt("c1", 2, 3)]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([{ side: "additions", lineNumber: 3 }]))
      assert.deepStrictEqual(childKeys(s.get(Locator.attr("slot", "annotation-additions-3"))), ["c1"])
    }))

  it.effect("opens the composer under selected lines, and Esc closes it", () =>
    Effect.gen(function*() {
      const range = { side: "old", start: 2, end: 2 } as const
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      s.loaded("files", [chunkFile]).loaded("change", viewWith([]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([]))
        .mounted(RenderDiff, range)
        .expectMount(rendered([{ side: "deletions", lineNumber: 2 }], range))
      assert.deepStrictEqual(childKeys(s.get(Locator.attr("slot", "annotation-deletions-2"))), ["composer"])
      s.fireDocument("keydown", { key: "Escape" })
        .expectMount(rendered([]))
        .expect(Locator.attr("slot")).toHaveCount(0)
    }))

  it.effect("writes the comment against the head its lines were selected at, after the head moved", () =>
    Effect.gen(function*() {
      const range = { side: "new", start: 2, end: 3 } as const
      const moved = CommitSha.make("b7d1e00")
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      s.loaded("files", [chunkFile]).loaded("change", viewWith([]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([]))
        .mounted(RenderDiff, range)
        .expectMount(rendered([{ side: "additions", lineNumber: 3 }], range))
        .props({ ...onCommit, head: moved })
        .loaded("files", [chunkFile])
        .loaded("change", { ...viewWith([]), head: moved })
      const [composer] = s.get(Locator.attr("slot", "annotation-additions-3")).children ?? []
      assert.deepStrictEqual(composer?.props?.change, { branch: "feature", base: "main", head: props.head })
    }))

  it.effect("closes the composer once the comment is saved", () =>
    Effect.gen(function*() {
      const range = { side: "new", start: 2, end: 3 } as const
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      s.loaded("files", [chunkFile]).loaded("change", viewWith([]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([]))
        .mounted(RenderDiff, range)
        .expectMount(rendered([{ side: "additions", lineNumber: 3 }], range))
        .childEmit(CommentComposer, "composer", CommentComposerEvents.Closed())
        .expectMount(rendered([]))
    }))

  it.effect("selects and reveals the lines a chat message links to, until you select others", () =>
    Effect.gen(function*() {
      const range = { side: "new", start: 2, end: 3 } as const
      const picked = { side: "old", start: 2, end: 2 } as const
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, { ...onCommit, shown: { path: commitPath, range } })
      s.loaded("files", [chunkFile]).loaded("change", viewWith([]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([], range, range))
        .mounted(RenderDiff, picked)
        .expectMount(rendered([{ side: "deletions", lineNumber: 2 }], picked))
    }))

  it.effect("reveals a thread's lines on every jump to them within the chunk, even a repeat of the last one", () =>
    Effect.gen(function*() {
      const first = { side: "new", start: 2, end: 2 } as const
      const second = { side: "new", start: 3, end: 3 } as const
      const jumpTo = (range: LineRange, count: number) => ({ place: { chunk: commitChunk, path: commitPath, range }, count, thread: null })
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, { ...onCommit, shown: { path: commitPath, range: first } })
      s.loaded("files", [chunkFile]).loaded("change", viewWith([]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([], first, first))
        .shared(JumpTo, jumpTo(second, 1))
        .props((current) => ({ ...current, shown: { path: commitPath, range: second } }))
        .expectMount(rendered([], second, second, 1))
        .shared(JumpTo, jumpTo(first, 2))
        .props((current) => ({ ...current, shown: { path: commitPath, range: first } }))
        .expectMount(rendered([], first, first, 2))
        .shared(JumpTo, jumpTo(first, 3))
        .expectMount(rendered([], first, first, 3))
    }))

  it.effect("redraws only the file a jump goes to, never the other files of the chunk", () =>
    Effect.gen(function*() {
      const range = { side: "new", start: 2, end: 2 } as const
      const otherFile = { ...chunkFile, file: Modified.make({ ...file, path: FilePath.make("src/frames/other.ts") }) }
      const other = RenderDiff({ file: otherFile, layout: "unified", selectable: true, annotations: [], selection: null, reveal: null, jump: 0 })
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, { ...onCommit, shown: { path: commitPath, range } })
      s.loaded("files", [chunkFile, otherFile]).loaded("change", viewWith([]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([], range, range))
        .expectMount(other)
        .shared(JumpTo, { place: { chunk: commitChunk, path: commitPath, range }, count: 1, thread: null })
        .expectMount(rendered([], range, range, 1))
        .expectMount(other)
    }))

  it.effect("ignores a jump to another chunk's lines", () =>
    Effect.gen(function*() {
      const range = { side: "new", start: 2, end: 2 } as const
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, { ...onCommit, shown: { path: commitPath, range } })
      s.loaded("files", [chunkFile]).loaded("change", viewWith([]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([], range, range))
        .shared(JumpTo, { place: { chunk: props.chunk, path: commitPath, range }, count: 1, thread: null })
        .expectMount(rendered([], range, range))
    }))

  it.effect("opens a hidden file when a thread jumps to its lines", () =>
    Effect.gen(function*() {
      const range = { side: "new", start: 2, end: 2 } as const
      const header = HtmlLocator.role("button", { name: new RegExp(commitPath) })
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      s.loaded("files", [chunkFile]).loaded("change", viewWith([]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([]))
        .click(header)
        .expectMount(ScrollIntoView())
        .expect(header).toHaveAttribute("aria-expanded", "false")
        .shared(JumpTo, { place: { chunk: commitChunk, path: commitPath, range }, count: 1, thread: null })
        .expect(header).toHaveAttribute("aria-expanded", "true")
    }))

  it.effect("lists an outdated comment written in this chunk below the files, collapsed", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      s.loaded("files", [chunkFile]).loaded("change", viewWith([commentAt("c2", { _tag: "Outdated" })]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([]))
      assert.deepStrictEqual(
        childKeys(s.get(HtmlLocator.role("region", { name: "Comments not on a shown line" }))).slice(-1),
        ["c2"]
      )
    }))

  it.effect("draws a comment on a hidden line below the hunk in that line's slot, and lists one past the file's end", () =>
    Effect.gen(function*() {
      const below = Array.from({ length: 27 }, (_, index) => `const line${index + 4} = ${index + 4}`)
      const longer = { ...chunkFile, newText: `${chunkFile.newText}${below.join("\n")}\n` }
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      s.loaded("files", [longer]).loaded("change", viewWith([openAt("hidden", 20, 21), openAt("gone", 40, 40)]))
        .expectMount(WatchFileAtTop())
        .expectMount(
          RenderDiff({
            file: longer,
            layout: "unified",
            selectable: true,
            annotations: [{ side: "additions", lineNumber: 21 }],
            selection: null,
            reveal: null,
            jump: 0
          })
        )
      assert.deepStrictEqual(childKeys(s.get(Locator.attr("slot", "annotation-additions-21"))), ["hidden"])
      assert.deepStrictEqual(
        childKeys(s.get(HtmlLocator.role("region", { name: "Comments not on a shown line" }))).slice(-1),
        ["gone"]
      )
    }))

  it.effect("puts an old-side comment in pierre's slot for that line when another chunk's lines above it change the gap", () =>
    Effect.gen(function*() {
      const base = Array.from({ length: 12 }, (_, index) => `b${index + 1}`)
      const head = [...base.slice(0, 2), "n3", ...base.slice(3, 6), "x1", "x2", ...base.slice(6, 9), "n12", ...base.slice(10)]
      const changeAt = (oldStart: number, newStart: number) => ({
        oldStart,
        oldLines: 1,
        newStart,
        newLines: 1,
        section: "",
        lines: [{ kind: "del", text: base[oldStart - 1]! }, { kind: "add", text: head[newStart - 1]! }] as const
      })
      const split = {
        file: Modified.make({ path: commitPath, hunks: [changeAt(3, 3), changeAt(10, 12)] }),
        oldText: `${base.join("\n")}\n`,
        newText: `${head.join("\n")}\n`
      }
      const onOld = commentAt("old", {
        _tag: "Open",
        place: { chunk: commitChunk, path: commitPath, range: { side: "old", start: 10, end: 10 } }
      }, { side: "old", start: 10, end: 10 })
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      s.loaded("files", [split]).loaded("change", viewWith([onOld]))
        .expectMount(WatchFileAtTop())
        .expectMount(
          RenderDiff({
            file: split,
            layout: "unified",
            selectable: true,
            annotations: [{ side: "deletions", lineNumber: 12 }],
            selection: null,
            reveal: null,
            jump: 0
          })
        )
      assert.deepStrictEqual(childKeys(s.get(Locator.attr("slot", "annotation-deletions-12"))), ["old"])
    }))

  it.effect("keeps old-side selection off in the interdiff view", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, { ...onCommit, since: CommitSha.make("3e1a9f0") })
      s.loaded("files", [chunkFile]).loaded("change", viewWith([]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([]))
        .mounted(RenderDiff, { side: "old", start: 2, end: 2 })
        .expect(Locator.attr("slot")).toHaveCount(0)
    }))

  it.effect("tells the sidebar which file is at the top as you scroll", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      s.loaded("files", [chunkFile]).loaded("change", viewWith([]))
        .expectMount(rendered([]))
        .mounted(WatchFileAtTop, commitPath)
        .sent(FileFocus, FileFocusMessage.Reached({ file: { chunk: commitChunk, path: commitPath } }))
    }))

  it.effect("scrolls to a file picked in the sidebar, and opens it when it was hidden", () =>
    Effect.gen(function*() {
      const header = HtmlLocator.role("button", { name: new RegExp(commitPath) })
      const picked = { chunk: commitChunk, path: commitPath }
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      s.loaded("files", [chunkFile]).loaded("change", viewWith([]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([]))
        .click(header)
        .expectMount(ScrollIntoView())
        .shared(FileFocus, { reading: picked, jump: picked })
        .sent(FileFocus, FileFocusMessage.Landed())
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(header).toHaveAttribute("aria-expanded", "true")
    }))

  it.effect("ignores a file picked in another chunk", () =>
    Effect.gen(function*() {
      const picked = { chunk: props.chunk, path: commitPath }
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, onCommit)
      s.loaded("files", [chunkFile]).loaded("change", viewWith([]))
        .expectMount(WatchFileAtTop())
        .expectMount(rendered([]))
        .shared(FileFocus, { reading: picked, jump: picked })
        .expectExact()
    }))

  it.effect("draws the chunk's file headers with grey lines while its files load, sized by each file's changes", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ChunkDiffNoDeps, props)
      const summary = {
        id: props.chunk,
        hash: props.hash,
        num: 1,
        title: "a.ts",
        summary: null,
        dependsOn: [],
        files: [
          { _tag: "Modified" as const, path: commitPath, adds: 2, dels: 1 },
          { _tag: "Added" as const, path: FilePath.make("src/frames/huge.ts"), adds: 4000, dels: 0 }
        ],
        review: { _tag: "Unreviewed" as const },
        adds: 4002,
        dels: 1
      }
      s.keepPending("files").loaded("change", { ...viewWith([]), chunks: [summary] })
        .expect(Locator.className("chunk-files")).toHaveAttribute("aria-busy", "true")
        .expect(HtmlLocator.role("button", { name: /huge\.ts\s*\+4000/ })).toHaveAttribute("aria-expanded", "true")
        .expect(Locator.className("fh-path")).toHaveCount(2)
        .expect(Locator.className("chunk-skeleton-line")).toHaveCount(skeletonRows({ adds: 2, dels: 1 }, "unified") + maxSkeletonRows)
    }))
})

describe("skeletonRows", () => {
  it("counts a row per changed line plus some context, side by side in split, and caps a huge file", () =>
    assert.deepStrictEqual(
      [
        skeletonRows({ adds: 2, dels: 1 }, "unified"),
        skeletonRows({ adds: 2, dels: 1 }, "split"),
        skeletonRows({ adds: 4000, dels: 0 }, "unified")
      ],
      [9, 8, maxSkeletonRows]
    ))
})
