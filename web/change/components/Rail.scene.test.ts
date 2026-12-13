import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Component, Router } from "effect/ui"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommentId, CommitSha, ContentHash, FilePath, PrNumber } from "../../../src/domain/ids"
import type { NextStep, PrStatus, PrView } from "../../../src/domain/ship"
import type { ChangeView, ChunkSummary } from "../../../src/domain/view"
import { AppNavigation } from "../../routes"
import { FileFocus, FileFocusMessage } from "./FileFocus"
import { FilesFolded } from "./FilesFolded"
import { PushPreview } from "./PushPreview"
import { type RailAt, RailNoDeps, ScrollIntoView } from "./Rail"

const chunk = (num: number, path: string): ChunkSummary => ({
  id: ChunkId.make(`file:${path}`),
  hash: ContentHash.make(`hash-${num}`),
  num,
  title: path,
  summary: null,
  dependsOn: [],
  files: [{ _tag: "Modified", path: FilePath.make(path), adds: 1, dels: 0 }],
  review: { _tag: "Unreviewed" },
  adds: 1,
  dels: 0
})

const [first, second, third] = [chunk(1, "a.ts"), chunk(2, "b.ts"), chunk(3, "c.ts")]

const view: ChangeView = {
  branch: "feature",
  base: { ref: "main", sha: CommitSha.make("base") },
  head: CommitSha.make("head"),
  untracked: [],
  chunker: { _tag: "PerFile" },
  overview: null,
  chunks: [first, second, third],
  totals: { files: 3, adds: 3, dels: 0 },
  progress: { approved: 0, total: 3 },
  comments: [],
  unsent: 0,
  chat: [],
  session: null,
  prs: [],
  verdict: { _tag: "Open" },
  settings: { layout: "unified", whitespace: "show" },
  lastVisit: null
}

const rowOf = (name: RegExp, part: string) =>
  Locator.inside(Locator.attr("data-chunk", name), Locator.className(part))

const rail = (props: { readonly at: RailAt }) =>
  HtmlScene.make(RailNoDeps, props).pipe(Effect.map((s) => s.shared(FilesFolded, false)))

const goTo = (target: ChunkSummary) => AppNavigation.Chunk.push({ params: { id: target.id } })

const at = (target: ChunkSummary) => ({ at: { _tag: "Chunk", id: target.id } }) as const

const onOverview = { at: { _tag: "Overview" } } as const

const planned: ChangeView = {
  ...view,
  untracked: [],
  chunker: { _tag: "Plan", agent: "Claude Code" },
  overview: { headline: "How it fits", paragraph: "", wiring: { nodes: [], edges: [] }, handoffs: [] },
  chunks: [{ ...first, review: { _tag: "Approved" } }, second, third]
}

const overviewLink = HtmlLocator.role("link", { name: /Overview/ })

describe("Rail", () => {
  it.effect("marks the chunk on screen as the current page", () =>
    Effect.gen(function*() {
      const s = yield* rail(at(second))
      s.loaded("change", view).expectMount(ScrollIntoView())
        .expect(HtmlLocator.role("link", { name: /b\.ts/ })).toHaveAttribute("aria-current", "page")
        .expect(HtmlLocator.role("link", { name: /a\.ts/ })).toHaveAttribute("aria-current", "false")
    }))

  for (const [key, target] of [["j", third], ["k", first]] as const) {
    it.effect(`goes from chunk 2 to chunk ${target.num} on ${key.toUpperCase()}`, () =>
      Effect.gen(function*() {
        const s = yield* rail(at(second))
        s.loaded("change", view).expectMount(ScrollIntoView())
          .fireDocument("keydown", { key })
          .expectExact(goTo(target))
          .resolve(Router.Push, "navigated")
      }))
  }

  it.effect("stays put at the ends of the stack", () =>
    Effect.gen(function*() {
      const s = yield* rail(at(third))
      s.loaded("change", view).expectMount(ScrollIntoView())
        .fireDocument("keydown", { key: "j" })
        .expectExact()
    }))

  it.effect("shows approved rows, and a changed tag with what changed since approval in place of the file count", () =>
    Effect.gen(function*() {
      const approved = { ...first, review: { _tag: "Approved" as const } }
      const changed = {
        ...third,
        review: { _tag: "Changed" as const, since: CommitSha.make("old"), interdiff: { adds: 1, dels: 1 } }
      }
      const s = yield* rail(at(second))
      s.loaded("change", { ...view, chunks: [approved, second, changed] }).expectMount(ScrollIntoView())
        .expect(rowOf(/a\.ts/, "cr")).toHaveAttribute("data-state", "approved")
        .expect(rowOf(/b\.ts/, "cr")).toHaveAttribute("data-state", "current")
        .expect(rowOf(/c\.ts/, "cr")).toHaveAttribute("data-state", "unreviewed")
        .expect(rowOf(/a\.ts/, "cr-file")).toHaveText("1 file")
        .expect(rowOf(/c\.ts/, "cr-changed")).toHaveText("changed +1 −1")
        .expect(rowOf(/c\.ts/, "cr-file")).toHaveCount(0)
    }))

  it.effect("tags a chunk whitespace changed when only hidden whitespace changed since approval, and counts lines when whitespace is shown", () =>
    Effect.gen(function*() {
      const spaced = { ...third, review: { _tag: "Changed" as const, since: CommitSha.make("old"), interdiff: { adds: 0, dels: 0 } } }
      const chunks = [first, second, spaced]
      const s = yield* rail(at(second))
      s.loaded("change", { ...view, chunks, settings: { layout: "unified", whitespace: "hide" } }).expectMount(ScrollIntoView())
        .expect(rowOf(/c\.ts/, "cr-changed")).toHaveText("whitespace changed")
        .loaded("change", { ...view, chunks, settings: { layout: "unified", whitespace: "show" } })
        .expect(rowOf(/c\.ts/, "cr-changed")).toHaveText("changed +0 −0")
    }))

  it.effect("ignores J while typing in a field", () =>
    Effect.gen(function*() {
      const s = yield* rail(at(first))
      s.loaded("change", view).expectMount(ScrollIntoView())
        .fireDocument("keydown", { key: "j", editable: true })
        .expectIgnored()
    }))

  it.effect("marks chunks with open comments (S-24), and where the agent asked (S-40)", () =>
    Effect.gen(function*() {
      const place = (start: number) => ({ chunk: third.id, path: FilePath.make("c.ts"), range: { side: "new", start, end: start } } as const)
      const comment = (id: string, state: ChangeView["comments"][number]["state"]) => ({
        id: CommentId.make(id),
        chunk: third.id,
        path: FilePath.make("c.ts"),
        range: { side: "new", start: 1, end: 1 } as const,
        commit: CommitSha.make("head"),
        lines: ["x"],
        body: "nit",
        createdAt: 0,
        replies: [],
        unsent: false,
        deletable: false,
        fixedIn: [],
        fixes: [],
        state
      })
      const s = yield* rail(at(first))
      s.loaded("change", {
        ...view,
        comments: [
          comment("c1", { _tag: "Open", place: place(1) }),
          comment("c2", { _tag: "Open", place: place(2) }),
          comment("c3", { _tag: "Resolved", place: place(3) })
        ]
      }).expectMount(ScrollIntoView())
        .expect(rowOf(/c\.ts/, "cr-note")).toHaveText("2 comments")
        .expect(Locator.className("cr-note")).toHaveCount(1)
      s.loaded("change", { ...view, comments: [comment("c1", { _tag: "Asked", place: place(1) })] })
        .expect(rowOf(/c\.ts/, "cr-note")).toHaveText("agent asked")
    }))

  it.effect("pins the Overview on top and says who chunked when the plan has overview notes (S-34)", () =>
    Effect.gen(function*() {
      const s = yield* rail(onOverview)
      s.loaded("change", planned).expectMount(ScrollIntoView())
        .expect(overviewLink).toHaveAttribute("aria-current", "page")
        .expect(Locator.className("ov")).toHaveAttribute("data-state", "current")
        .expect(Locator.className("rail-chunker")).toHaveText("chunked by Claude Code")
    }))

  it.effect("has no Overview row when there is no overview (S-02)", () =>
    Effect.gen(function*() {
      const s = yield* rail(at(first))
      s.loaded("change", view).expectMount(ScrollIntoView())
        .expect(overviewLink).toHaveCount(0)
        .expect(Locator.className("rail-chunker")).toHaveText("one per file")
    }))

  it.effect("goes from the Overview to the first chunk left to approve on J", () =>
    Effect.gen(function*() {
      const s = yield* rail(onOverview)
      s.loaded("change", planned).expectMount(ScrollIntoView())
        .fireDocument("keydown", { key: "j" })
        .expectExact(goTo(second))
        .resolve(Router.Push, "navigated")
    }))

  const shipped = (number: number, chunk: ChunkSummary, status: PrStatus, next: NextStep = { _tag: "None" }): PrView => ({
    number: PrNumber.make(number),
    url: `https://github.com/acme/frames/pull/${number}`,
    head: `feature-${number}`,
    commit: CommitSha.make("c"),
    chunk: chunk.id,
    status,
    unreachable: null,
    next,
    described: false
  })

  it.effect("S-20: shipped chunks read \"in #1291\"; merged or closed ones say so, and merged ones are greyed (section 13)", () =>
    Effect.gen(function*() {
      const s = yield* rail(onOverview)
      s.loaded("change", {
        ...view,
        prs: [
          shipped(1290, first, { _tag: "Merged" }),
          shipped(1291, second, { _tag: "Draft" }),
          shipped(1292, third, { _tag: "Closed" })
        ]
      })
        .expect(rowOf(/a\.ts/, "pr-link")).toHaveText("merged in #1290 ↗")
        .expect(HtmlLocator.role("link", { name: /a\.ts/ })).toHaveAttribute("data-merged", "true")
        .expect(rowOf(/b\.ts/, "pr-link")).toHaveText("in #1291 ↗")
        .expect(rowOf(/c\.ts/, "pr-link")).toHaveText("closed in #1292 ↗")
    }))

  it.effect("opens a row's PR in a new tab, at the link stored when it opened, outside the link to the chunk", () =>
    Effect.gen(function*() {
      const onGraphite = { ...shipped(1291, second, { _tag: "Draft" }), url: "https://app.graphite.com/github/pr/acme/frames/1291" }
      const s = yield* rail(at(second))
      s.loaded("change", { ...view, prs: [shipped(1290, first, { _tag: "Draft" }), onGraphite] }).expectMount(ScrollIntoView())
        .expect(HtmlLocator.role("link", { name: "in #1290" })).toHaveAttribute("href", "https://github.com/acme/frames/pull/1290")
        .expect(HtmlLocator.role("link", { name: "in #1290" })).toHaveAttribute("target", "_blank")
        .expect(HtmlLocator.role("link", { name: "in #1290" })).toHaveAttribute("title", "Open PR #1290 in GitHub")
        .expect(HtmlLocator.role("link", { name: "in #1291" })).toHaveAttribute("href", onGraphite.url)
        .expect(HtmlLocator.role("link", { name: "in #1291" })).toHaveAttribute("title", "Open PR #1291 in Graphite")
        .expect(Locator.inside(HtmlLocator.role("link", { name: /a\.ts/ }), Locator.className("pr-link"))).toHaveCount(0)
        .expect(Locator.inside(HtmlLocator.role("link", { name: /b\.ts/ }), Locator.className("pr-link"))).toHaveCount(0)
    }))

  it.effect("marks the chunks Push would rebuild while you hover it, and only those", () =>
    Effect.gen(function*() {
      const pushing = (name: RegExp) => HtmlLocator.role("link", { name })
      const s = yield* rail(onOverview)
      s.loaded("change", {
        ...view,
        prs: [
          shipped(1290, first, { _tag: "Draft" }),
          shipped(1291, second, { _tag: "Draft" }, { _tag: "Push" }),
          shipped(1292, third, { _tag: "Draft" })
        ]
      })
        .expect(pushing(/b\.ts/)).toHaveAttribute("data-pushing", "false")
        .shared(PushPreview, PrNumber.make(1291))
        .expect(pushing(/a\.ts/)).toHaveAttribute("data-pushing", "false")
        .expect(pushing(/b\.ts/)).toHaveAttribute("data-pushing", "true")
        .expect(pushing(/c\.ts/)).toHaveAttribute("data-pushing", "true")
        .shared(PushPreview, null)
        .expect(pushing(/b\.ts/)).toHaveAttribute("data-pushing", "false")
    }))

  it.effect("marks nothing once the hovered PR has nothing left to push", () =>
    Effect.gen(function*() {
      const s = yield* rail(onOverview)
      s.loaded("change", { ...view, prs: [shipped(1290, first, { _tag: "Draft" })] })
        .shared(PushPreview, PrNumber.make(1290))
        .expect(HtmlLocator.role("link", { name: /a\.ts/ })).toHaveAttribute("data-pushing", "false")
    }))

  const entity = FilePath.make("src/modules/messaging/domain/entities/chat.entity.ts")
  const endpoint = FilePath.make("src/modules/messaging/infrastructure/http/endpoints/chat-endpoint.model.ts")
  const split: ChunkSummary = {
    ...second,
    files: [
      { _tag: "Modified", path: entity, adds: 120, dels: 10 },
      { _tag: "Added", path: endpoint, adds: 41, dels: 12 }
    ]
  }
  const files = HtmlLocator.role("list", { name: "Files in chunk 2" })
  const fileButton = (name: RegExp) => HtmlLocator.role("button", { name })
  const fold = HtmlLocator.role("button", { name: /^\d+ files? [›⌄]$/ })

  it.effect("lists the open chunk's files, folder in grey before the name, and marks the one you're reading", () =>
    Effect.gen(function*() {
      const s = yield* rail(at(split))
      s.loaded("change", { ...view, chunks: [first, split, third] }).expectMount(ScrollIntoView())
        .expect(Locator.className("rail-files")).toHaveCount(1)
        .expect(Locator.inside(fileButton(/chat-endpoint/), Locator.className("rail-file-folder")))
        .toHaveText("src/modules/messaging/infrastructure/http/endpoints/")
        .expect(Locator.inside(fileButton(/chat-endpoint/), Locator.className("rail-file-name")))
        .toHaveText("chat-endpoint.model.ts")
        .expect(fileButton(/chat-endpoint/)).toHaveText(/\+41−12$/)
        .expect(fileButton(/chat-endpoint/)).toHaveAttribute("aria-current", "false")
        .shared(FileFocus, { reading: { chunk: split.id, path: endpoint }, jump: null })
        .expect(fileButton(/chat-endpoint/)).toHaveAttribute("aria-current", "true")
        .expect(fileButton(/chat\.entity/)).toHaveAttribute("aria-current", "false")
        .shared(FileFocus, { reading: { chunk: first.id, path: endpoint }, jump: null })
        .expect(fileButton(/chat-endpoint/)).toHaveAttribute("aria-current", "false")
    }))

  it.effect("jumps to a file you click in the list", () =>
    Effect.gen(function*() {
      const s = yield* rail(at(split))
      s.loaded("change", { ...view, chunks: [first, split, third] }).expectMount(ScrollIntoView())
        .click(fileButton(/chat-endpoint/))
        .sent(FileFocus, FileFocusMessage.Picked({ file: { chunk: split.id, path: endpoint } }))
    }))

  it.effect("folds the file list away with the file count, and keeps it folded from chunk to chunk", () =>
    Effect.gen(function*() {
      const s = yield* rail(at(split))
      s.loaded("change", { ...view, chunks: [first, split, third] }).expectMount(ScrollIntoView())
        .expect(fold).toHaveText("2 files ⌄")
        .expect(fold).toHaveAttribute("aria-expanded", "true")
        .click(fold)
        .expectExact(FilesFolded.set(true))
        .resolve(FilesFolded.set(true), Component.noop)
        .shared(FilesFolded, true)
        .expect(files).toHaveCount(0)
        .expect(fold).toHaveText("2 files ›")
        .expect(fold).toHaveAttribute("aria-expanded", "false")
        .props(at(third))
        .expectMount(ScrollIntoView())
        .expect(Locator.className("rail-files")).toHaveCount(0)
        .expect(fold).toHaveText("1 file ›")
    }))

  it.effect("keeps the changed tag next to the file count on the open chunk", () =>
    Effect.gen(function*() {
      const changed = { ...split, review: { _tag: "Changed" as const, since: CommitSha.make("old"), interdiff: { adds: 2, dels: 2 } } }
      const s = yield* rail(at(changed))
      s.loaded("change", { ...view, chunks: [first, changed, third] }).expectMount(ScrollIntoView())
        .expect(fold).toHaveText("2 files ⌄")
        .expect(rowOf(/b\.ts/, "cr-changed")).toHaveText("changed +2 −2")
    }))

  it.effect("shows no files when no chunk is open", () =>
    Effect.gen(function*() {
      const s = yield* rail(onOverview)
      s.loaded("change", { ...view, chunks: [first, split, third] })
        .expect(Locator.className("rail-files")).toHaveCount(0)
        .expect(fold).toHaveCount(0)
    }))
})
