import { type ExpandedHunksMap, FileDiff as DiffView, type FileDiffMetadata, i18n, type SelectedLineRange } from "@pierre/diffs"
import { Effect, Equal, Layer, Option, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Mount, UiSchema, type View } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import {
  Anchor,
  type CommentView,
  LineRange,
  Place,
  placeOf,
  pathOnSide,
  shownIn,
  showsFile,
  type Side
} from "../../../src/domain/comments"
import { ChunkFile, type FileDiff, lineCounts, textLines } from "../../../src/domain/diff"
import { ChunkId, CommitSha, ContentHash, FilePath } from "../../../src/domain/ids"
import { type ChangeAt, type Counts, DiffSettings } from "../../../src/domain/review"
import { changeAt, type ChunkSummary, listeningAgent } from "../../../src/domain/view"
import { ShowAfter } from "../../components/ShowAfter"
import { FileHeader } from "../../kit/FileHeader"
import { ChunkFiles, chunkFilesArgs } from "../queries/ChunkFiles"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient } from "../services/ApiClient"
import { PickedLines } from "./AskInChat"
import { chatOff } from "./ChatPanel"
import "./ChunkDiff.css"
import { CommentComposer, nextFrame } from "./CommentComposer"
import { CommentThread } from "./CommentThread"
import { FileFocus, FileFocusMessage, FileInChunk } from "./FileFocus"
import { JumpTo } from "./JumpTo"
import { expansionFor, type FileLine, linesFrom, revealedLines, sameExpansion } from "./hiddenLines"
import hiddenLinesCss from "./hiddenLines.css?inline"
import oldNumbersCss from "./oldNumbers.css?inline"
import { type AlignedFile, alignOld, toPierreDiff } from "./patch"
import { ScrollIntoView } from "./Rail"
import { nextReveal, type Revealed } from "./reveal"
import { syntaxTheme } from "./syntaxTheme"

const Layout = DiffSettings.fields.layout

const PierreSide = Schema.Literals(["additions", "deletions"])
const pierreSide = (side: Side) => side === "new" ? "additions" : "deletions"
const sideOf = (side: typeof PierreSide.Type): Side => side === "additions" ? "new" : "old"

const Annotation = Schema.Struct({ side: PierreSide, lineNumber: Schema.Int })

interface DiffEvents {
  readonly onLineSelectionEnd: (range: SelectedLineRange | null) => void
  readonly onPostRender: () => void
}

const baseNumbersCss = ({ filled, chunkFile, baseLineOf }: AlignedFile) => {
  if (!filled) return ""
  const relabeled = chunkFile.file.hunks.flatMap((hunk) => linesFrom(hunk.oldStart, hunk.oldLines)).map((line) =>
    `[data-column-number="${line}"]:is([data-line-type="change-deletion"], [data-deletions] *) [data-line-number-content]::after { content: "${baseLineOf.get(line)}" }`
  )
  return [oldNumbersCss, ...relabeled].join("\n")
}

const optionsFor = (layout: typeof Layout.Type, selectable: boolean, events: DiffEvents, numbersCss = "") => ({
  theme: syntaxTheme,
  themeType: "dark" as const,
  diffStyle: layout,
  diffIndicators: "classic" as const,
  hunkSeparators: "line-info" as const,
  expansionLineCount: 20,
  collapsedContextThreshold: 0,
  unsafeCSS: `${hiddenLinesCss}\n${numbersCss}`,
  disableFileHeader: true,
  enableLineSelection: selectable,
  ...events
})

const hiddenLineMessages = {
  unmodifiedLines: "{count, plural, one {⋯ # hidden line} other {⋯ # hidden lines}}",
  expandAll: ""
}

class ExpandableDiff extends DiffView {
  get expanded(): ExpandedHunksMap {
    return this.hunksRenderer.getExpandedHunksMap()
  }
  set expanded(expanded: ExpandedHunksMap) {
    this.hunksRenderer.setExpandedHunksMap(expanded)
  }
}

const linesOf = (range: LineRange | null): ReadonlyArray<FileLine> =>
  range === null ? [] : linesFrom(range.start, range.end - range.start + 1).map((line) => ({ side: range.side, line }))

const oldLinesVia = (lines: ReadonlyMap<number, number>, range: LineRange | null): LineRange | null => {
  if (range === null || range.side === "new") return range
  const start = lines.get(range.start)
  const end = lines.get(range.end)
  return start === undefined || end === undefined ? null : { ...range, start, end }
}

const selectedRange = (range: SelectedLineRange | null): LineRange | null => {
  if (range === null) return null
  const side = range.side ?? "additions"
  if ((range.endSide ?? side) !== side) return null
  return {
    side: sideOf(side),
    start: Math.min(range.start, range.end),
    end: Math.max(range.start, range.end)
  }
}

interface Drawing {
  readonly file: ChunkFile
  readonly layout: typeof Layout.Type
  readonly selectable: boolean
  readonly annotations: ReadonlyArray<typeof Annotation.Type>
}

interface Drawn {
  readonly drawing: Drawing
  readonly aligned: AlignedFile
  readonly fileDiff: FileDiffMetadata
}

export const RenderDiff = Mount.makeStream(
  "RenderDiff",
  {
    args: {
      file: ChunkFile,
      layout: Layout,
      selectable: Schema.Boolean,
      annotations: Schema.Array(Annotation),
      selection: Schema.NullOr(LineRange),
      reveal: Schema.NullOr(LineRange),
      jump: Schema.Int
    }
  },
  (node: HTMLElement, _args, changes) =>
    Stream.callback<LineRange>(Effect.fnUntraced(function*(queue) {
      let revealed: Revealed | null = null
      let revealing = false
      let drawn: Drawn | null = null
      const revealSelection = () => {
        const line = node.shadowRoot?.querySelector("[data-selected-line]")
        if (!revealing || line == null) return
        revealing = false
        line.scrollIntoView({ block: "center" })
      }
      const events: DiffEvents = {
        onLineSelectionEnd: (range) => {
          const picked = drawn === null ? null : oldLinesVia(drawn.aligned.baseLineOf, selectedRange(range))
          if (picked !== null) Queue.offerUnsafe(queue, picked)
        },
        onPostRender: revealSelection
      }
      const view = yield* Effect.acquireRelease(
        Effect.sync(() => {
          i18n.set({ messages: hiddenLineMessages })
          return new ExpandableDiff(optionsFor("unified", true, events))
        }),
        (view) => Effect.sync(() => view.cleanUp())
      )
      yield* Stream.runForEach(changes, ({ file, layout, selectable, annotations, selection, reveal, jump }) =>
        Effect.sync(() => {
          const next = nextReveal(revealed, reveal, jump)
          if (next !== null) {
            revealed = next
            revealing = true
          }
          const drawing = { file, layout, selectable, annotations }
          const kept = drawn !== null && Equal.equals(drawn.drawing, drawing) ? drawn : null
          const current = kept?.aligned ?? alignOld(file)
          const fileDiff = kept?.fileDiff ?? toPierreDiff(current.chunkFile)
          const shown = view.fileDiff === undefined ? [] : revealedLines(view.fileDiff, view.expanded)
          const commented = annotations.map(({ side, lineNumber }) => ({ side: sideOf(side), line: lineNumber }))
          const picked = oldLinesVia(current.pierreLineOf, selection)
          const expanded = expansionFor(fileDiff, [...shown, ...commented, ...linesOf(oldLinesVia(current.pierreLineOf, reveal))])
          if (kept === null || !sameExpansion(expanded, view.expanded)) {
            drawn = { drawing, aligned: current, fileDiff }
            view.setOptions(optionsFor(layout, selectable, events, baseNumbersCss(current)))
            view.expanded = expanded
            view.render({
              fileDiff,
              fileContainer: node,
              lineAnnotations: [...annotations],
              forceRender: true
            })
          }
          view.setSelectedLines(picked === null ? null : { start: picked.start, end: picked.end, side: pierreSide(picked.side) })
        }).pipe(Effect.andThen(nextFrame), Effect.andThen(Effect.sync(revealSelection)))).pipe(Effect.forkScoped)
    }))
)

const scrollerOf = (node: HTMLElement): HTMLElement => {
  for (let parent = node.parentElement; parent !== null; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent
  }
  return document.documentElement
}

const fileAtTop = (files: ReadonlyArray<HTMLElement>, scroller: HTMLElement) => {
  const scrolledToEnd = scroller.scrollTop > 0 &&
    scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1
  if (scrolledToEnd) return files.at(-1)
  const top = scroller.getBoundingClientRect().top + 1
  return files.findLast((file) => file.getBoundingClientRect().top <= top) ?? files[0]
}

export const WatchFileAtTop = Mount.makeStream("WatchFileAtTop", {}, (node: HTMLElement) =>
  Stream.callback<FilePath>(Effect.fnUntraced(function*(queue) {
    const scroller = scrollerOf(node)
    let reported: string | undefined
    let frame = 0
    const report = () => {
      const files = [...node.querySelectorAll<HTMLElement>(":scope > .chunk-file")]
      const path = fileAtTop(files, scroller)?.dataset.path
      if (path === undefined || path === reported) return
      reported = path
      Queue.offerUnsafe(queue, FilePath.make(path))
    }
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(report)
    }
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        scroller.addEventListener("scroll", onScroll, { passive: true })
        report()
      }),
      () =>
        Effect.sync(() => {
          scroller.removeEventListener("scroll", onScroll)
          cancelAnimationFrame(frame)
        })
    )
  })))

const ChunkFileSection = Html.ref("ChunkFileSection", "section")

export const DiffsContainer = Html.customElement({ tag: "diffs-container" })

const ChunkDiffMessage = UiSchema.TaggedEnum({
  SelectedLines: { path: FilePath, range: LineRange },
  ClosedComposer: {},
  ToggledFile: { path: FilePath },
  ReachedFile: { path: FilePath },
  GotJump: { file: FileInChunk },
  JumpedToLines: { place: Place }
})

export const shownPath = (file: FileDiff | ChunkSummary["files"][number]) => file._tag === "Renamed" ? `${file.from} → ${file.path}` : file.path

export const skeletonDelay = 150

const contextRows = 6

export const maxSkeletonRows = 24

export const skeletonRows = (counts: Counts, layout: typeof Layout.Type) =>
  Math.min(maxSkeletonRows, (layout === "split" ? Math.max(counts.adds, counts.dels) : counts.adds + counts.dels) + contextRows)

const barWidth = (row: number) => 28 + ((row * 47) % 61)

const Skeleton = <M>(h: Html.H<M>, input: {
  readonly files: ChunkSummary["files"]
  readonly layout: typeof Layout.Type
  readonly untracked: ReadonlyArray<FilePath>
  readonly collapsed: ReadonlyArray<FilePath>
  readonly toggled: (path: FilePath) => M
}) =>
  h.div.class("chunk-files").attr("aria-busy", "true").children(
    input.files.map((file) => {
      const collapsed = input.collapsed.includes(file.path)
      return h.section.key(file.path).class("chunk-file").children(
        FileHeader(h, {
          path: shownPath(file),
          adds: file.adds,
          dels: file.dels,
          untracked: input.untracked.includes(file.path),
          collapsed,
          onToggle: input.toggled(file.path)
        }),
        h.div.class("chunk-file-diff chunk-skeleton").attr("hidden", collapsed ? "hidden" : undefined).children(
          Array.from({ length: skeletonRows(file, input.layout) }, (_, row) =>
            h.div.key(String(row)).class("chunk-skeleton-line").attr("style", `width: ${barWidth(row)}%`))
        )
      )
    })
  )

const drawnIn = ({ chunkFile, pierreLineOf }: AlignedFile, place: Place, since: CommitSha | null) =>
  place.range.side === "new"
    ? place.range.end <= textLines(chunkFile.newText).length
    : since === null && pierreLineOf.has(place.range.end)

const pierreLine = (pierreLineOf: ReadonlyMap<number, number>, range: LineRange) =>
  range.side === "new" ? range.end : pierreLineOf.get(range.end) ?? range.end

const slotOf = (side: Side, line: number) => `annotation-${pierreSide(side)}-${line}`

interface Inline<M, R> {
  readonly range: LineRange
  readonly node: View.Node<M, R>
}

interface Slot<M, R> {
  readonly side: Side
  readonly line: number
  readonly nodes: ReadonlyArray<View.Node<M, R>>
}

const slotsOf = <M, R>(
  inline: ReadonlyArray<Inline<M, R>>,
  pierreLineOf: ReadonlyMap<number, number>
): ReadonlyArray<Slot<M, R>> => {
  const slots = new Map<string, Slot<M, R>>()
  for (const { range, node } of inline) {
    const line = pierreLine(pierreLineOf, range)
    const name = slotOf(range.side, line)
    slots.set(name, { side: range.side, line, nodes: [...(slots.get(name)?.nodes ?? []), node] })
  }
  return [...slots.values()]
}

const File = <M, R>(h: Html.H<M>, input: {
  readonly chunkFile: ChunkFile
  readonly pierreLineOf: ReadonlyMap<number, number>
  readonly untracked: boolean
  readonly collapsed: boolean
  readonly toggled: M
  readonly layout: typeof Layout.Type
  readonly inline: ReadonlyArray<Inline<M, R>>
  readonly selection: LineRange | null
  readonly reveal: LineRange | null
  readonly jump: number
  readonly selected: (range: LineRange) => M
}) => {
  const { file } = input.chunkFile
  const slots = slotsOf(input.inline, input.pierreLineOf)
  const header = FileHeader(h, {
    path: shownPath(file),
    ...lineCounts([file]),
    untracked: input.untracked,
    collapsed: input.collapsed,
    onToggle: input.toggled
  })
  const section = h.section.key(file.path).class("chunk-file").ref(ChunkFileSection.at(file.path)).attr("data-path", file.path)
  return section.children(
    input.collapsed ? header.onMount(ScrollIntoView()) : header,
    DiffsContainer(h).class("chunk-file-diff").attr("hidden", input.collapsed ? "hidden" : undefined)
      .onMount(
        RenderDiff({
          file: input.chunkFile,
          layout: input.layout,
          selectable: true,
          annotations: slots.map((slot) => ({ side: pierreSide(slot.side), lineNumber: slot.line })),
          selection: input.selection,
          reveal: input.reveal,
          jump: input.jump
        }).pipe(Mount.map(input.selected))
      )
      .children(
        slots.map((slot) => {
          const name = slotOf(slot.side, slot.line)
          return h.div.key(name).attr("slot", name).class("chunk-threads").children(slot.nodes)
        })
      )
  )
}

const placedOn = (aligned: AlignedFile, comments: ReadonlyArray<CommentView>, since: CommitSha | null) =>
  comments.flatMap((comment) => {
    const place = placeOf(comment.state)
    return place !== null && showsFile([aligned.chunkFile.file], place) && drawnIn(aligned, place, since)
      ? [{ comment, place }]
      : []
  })

const ChunkDiffProps = Schema.Struct({
  chunk: ChunkId,
  hash: ContentHash,
  head: CommitSha,
  since: Schema.NullOr(CommitSha),
  shown: Schema.NullOr(Anchor),
  ...DiffSettings.fields
})

const emptyNote = (props: typeof ChunkDiffProps.Type) => {
  if (props.whitespace === "hide") {
    return props.since === null ? "Only whitespace changed in this chunk." : "Only whitespace changed since your review."
  }
  return props.since === null ? "This chunk has no changed lines." : "Nothing changed in this chunk's files since your review."
}

const Thread = <M>(h: Html.H<M>, comment: CommentView, change: ChangeAt, agent: string | null) =>
  CommentThread(h, { key: comment.id, props: { comment, change, agent } })

export const ChunkDiffNoDeps = Html.component({
  name: "ChunkDiff",
  props: ChunkDiffProps,
  model: Schema.Struct({ composer: Schema.NullOr(PickedLines), collapsed: Schema.Array(FilePath) }),
  message: ChunkDiffMessage,
  queries: {
    files: {
      query: ChunkFiles,
      args: ({ props }) => chunkFilesArgs(props)
    },
    change: { query: LiveChange, args: () => ({}) }
  },
  reads: {
    focus: {
      provider: FileFocus,
      onChange: ({ jump }) => jump === null ? undefined : ChunkDiffMessage.GotJump({ file: jump })
    },
    jump: {
      provider: JumpTo,
      onChange: ({ place }) => place === null ? undefined : ChunkDiffMessage.JumpedToLines({ place })
    }
  }
}).make({
  init: () => ({ composer: null, collapsed: [] }),
  update: {
    SelectedLines: ($, composer) => {
      if (composer.range.side === "old" && $.props.since !== null) return $.model
      return $.evolve({ composer: { path: composer.path, range: composer.range, head: $.props.head } })
    },
    ClosedComposer: ($) => $.evolve({ composer: null }),
    ToggledFile: ($, { path }) =>
      $.evolve({
        collapsed: $.model.collapsed.includes(path)
          ? $.model.collapsed.filter((collapsed) => collapsed !== path)
          : [...$.model.collapsed, path]
      }),
    ReachedFile: ($, { path }) => $.send(FileFocus, FileFocusMessage.Reached({ file: { chunk: $.props.chunk, path } })),
    GotJump: ($, { file }) => {
      if (file.chunk !== $.props.chunk) return $.model
      return $.evolve({ collapsed: $.model.collapsed.filter((collapsed) => collapsed !== file.path) })
        .send(FileFocus, FileFocusMessage.Landed())
        .run(
          HtmlCommand.ScrollIntoView.make({ ref: ChunkFileSection.at(file.path), options: { block: "start" } })
            .pipe(Command.asNoop)
        )
    },
    JumpedToLines: ($, { place }) => {
      if (place.chunk !== $.props.chunk) return $.model
      const files = AsyncResult.isSuccess($.queries.files) ? $.queries.files.value : []
      const target = files.find(({ file }) => pathOnSide(file, place.range.side) === place.path)
      return $.evolve({ collapsed: $.model.collapsed.filter((collapsed) => collapsed !== target?.file.path) })
    }
  },
  subscriptions: ({ model }) =>
    model.composer === null ? [] : [HtmlSubscription.shortcuts([{ key: "Escape", message: ChunkDiffMessage.ClosedComposer() }])],
  view: (h, model) => {
    const view = AsyncResult.isSuccess(h.queries.change) ? h.queries.change.value : undefined
    return AsyncResult.match(h.queries.files, {
      onInitial: () => {
        const summary = view?.chunks.find((chunk) => chunk.id === h.props.chunk)
        if (summary === undefined) return h.p.class("chunk-diff-note").children("Loading the diff…")
        return ShowAfter(h, {
          key: "skeleton",
          props: { millis: skeletonDelay },
          slots: {
            body: Skeleton(h, {
              files: summary.files,
              layout: h.props.layout,
              untracked: view?.untracked ?? [],
              collapsed: model.collapsed,
              toggled: (path) => ChunkDiffMessage.ToggledFile({ path })
            })
          }
        })
      },
      onFailure: (failure) =>
        h.p.class("chunk-diff-note").attr("role", "alert").children(
          Option.exists(AsyncResult.error(failure), (error) => error._tag === "ChunkNotFound")
            ? "This chunk changed. Loading the new version…"
            : "Couldn't load the diff."
        ),
      onSuccess: ({ value: chunkFiles }) => {
        if (chunkFiles.length === 0) return h.p.class("chunk-diff-note").children(emptyNote(h.props))
        const change = view === undefined ? null : changeAt(view)
        const agent = view === undefined ? null : listeningAgent(view)
        const off = view === undefined ? null : chatOff(view)
        const here = view?.comments.filter((comment) => shownIn(comment) === h.props.chunk) ?? []
        const alignedFiles = chunkFiles.map(alignOld)
        const placed = alignedFiles.map((aligned) => placedOn(aligned, here, h.props.since))
        const drawn = new Set(placed.flat().map(({ comment }) => comment.id))
        const offLines = here.filter((comment) => !drawn.has(comment.id))
        const jump = h.reads.jump.place?.chunk === h.props.chunk ? h.reads.jump.count : 0
        const list = h.div.class("chunk-files")
          .onMount(WatchFileAtTop().pipe(Mount.map((path) => ChunkDiffMessage.ReachedFile({ path }))))
        return list.children(
          chunkFiles.map((chunkFile, index) => {
            const { file } = chunkFile
            const { composer } = model
            const composing = composer !== null && pathOnSide(file, composer.range.side) === composer.path
            const { shown } = h.props
            const reveal = !composing && shown !== null && pathOnSide(file, shown.range.side) === shown.path ? shown.range : null
            return File(h, {
              chunkFile,
              pierreLineOf: alignedFiles[index]!.pierreLineOf,
              untracked: view?.untracked.includes(file.path) ?? false,
              collapsed: model.collapsed.includes(file.path),
              toggled: ChunkDiffMessage.ToggledFile({ path: file.path }),
              layout: h.props.layout,
              inline: change === null ? [] : [
                ...(placed[index] ?? []).map(({ comment, place }) => ({
                  range: place.range,
                  node: Thread(h, comment, change, agent)
                })),
                ...(composing ?
                  [{
                    range: composer.range,
                    node: CommentComposer(h, {
                      key: "composer",
                      props: {
                        change: { ...change, head: composer.head },
                        chunk: h.props.chunk,
                        path: composer.path,
                        range: composer.range,
                        chatOff: off
                      },
                      onEmit: { Closed: () => ChunkDiffMessage.ClosedComposer() }
                    })
                  }] :
                  [])
              ],
              selection: composing ? composer.range : reveal,
              reveal,
              jump: reveal === null ? 0 : jump,
              selected: (range) =>
                ChunkDiffMessage.SelectedLines({ path: pathOnSide(file, range.side) ?? file.path, range })
            })
          }),
          change !== null && offLines.length > 0 &&
            h.section.class("chunk-off-lines").attr("aria-label", "Comments not on a shown line").children(
              h.h2.class("chunk-off-lines-title").children("Comments not on a shown line"),
              offLines.map((comment) => Thread(h, comment, change, agent))
            )
        )
      }
    })
  }
})

export const ChunkDiff = ChunkDiffNoDeps.pipe(
  Component.provide(Layer.mergeAll(ChunkFiles.layer, LiveChange.layer).pipe(Layer.provide(ApiClient.layer)))
)
