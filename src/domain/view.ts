import { Schema } from "effect"
import { ChatEntry, chatEntries, type ChatMessage } from "./chat"
import { type FileDiff, lineCounts } from "./diff"
import {
  canDelete,
  commentState,
  CommentView,
  type FixSite,
  fixOf,
  fixPathsOf,
  fixSize,
  isOpen,
  needsSend,
  openCommentsIn,
  placeOf,
  type Placement,
  type Reply,
  shownIn
} from "./comments"
import { ChunkId, type CommentId, CommitSha, ContentHash, FilePath, type PrNumber, type ReplyId } from "./ids"
import {
  allApproved,
  ChunkReview,
  chunkReview,
  Counts,
  DiffSettings,
  firstToApprove,
  Page,
  progress,
  type ReviewFacts,
} from "./review"
import { Overview, type Plan } from "./plan"
import { type Presence, SessionView, sessionView } from "./session"
import { type Fetched, prViews, PrView, Verdict, verdict } from "./ship"
import type { Stack } from "./stack"

const CountFields = Counts.fields

const FileSummary = Schema.Union([
  Schema.Struct({ _tag: Schema.Literals(["Added", "Deleted", "Modified"]), path: FilePath, ...CountFields }),
  Schema.TaggedStruct("Renamed", { from: FilePath, path: FilePath, ...CountFields })
])
type FileSummary = typeof FileSummary.Type

export const ChunkSummary = Schema.Struct({
  id: ChunkId,
  hash: ContentHash,
  num: Schema.Int,
  title: Schema.String,
  summary: Schema.NullOr(Schema.String),
  dependsOn: Schema.Array(ChunkId),
  files: Schema.Array(FileSummary),
  review: ChunkReview,
  ...CountFields
})
export type ChunkSummary = typeof ChunkSummary.Type

export const Chunker = Schema.Union([
  Schema.TaggedStruct("PerFile", {}),
  Schema.TaggedStruct("Plan", { agent: Schema.String })
])
export type Chunker = typeof Chunker.Type

export const ChangeView = Schema.Struct({
  branch: Schema.NullOr(Schema.String),
  base: Schema.Struct({ ref: Schema.String, sha: CommitSha }),
  head: CommitSha,
  untracked: Schema.Array(FilePath),
  chunker: Chunker,
  overview: Schema.NullOr(Overview),
  chunks: Schema.Array(ChunkSummary),
  totals: Schema.Struct({ files: Schema.Int, ...CountFields }),
  progress: Schema.Struct({ approved: Schema.Int, total: Schema.Int }),
  comments: Schema.Array(CommentView),
  unsent: Schema.Int,
  chat: Schema.Array(ChatEntry),
  session: Schema.NullOr(SessionView),
  prs: Schema.Array(PrView),
  verdict: Verdict,
  settings: DiffSettings,
  lastVisit: Schema.NullOr(Page)
})
export type ChangeView = typeof ChangeView.Type

const fileSummary = (file: FileDiff): FileSummary => {
  const counts = lineCounts([file])
  return file._tag === "Renamed"
    ? { _tag: "Renamed", from: file.from, path: file.path, ...counts }
    : { _tag: file._tag, path: file.path, ...counts }
}

interface Numbered {
  readonly id: ChunkId
  readonly num: number
}

export interface FixedBy {
  readonly chunks: ReadonlyArray<ChunkId>
  readonly files: ReadonlyArray<FileDiff>
}

export const fixedElsewhere = (
  replies: ReadonlyArray<Reply>,
  home: ChunkId,
  fixes: ReadonlyMap<ReplyId, FixedBy>,
  chunks: ReadonlyArray<Numbered>
): ReadonlyArray<FixSite> =>
  replies.flatMap((reply) => {
    const fix = fixOf(reply)
    const changed = fixes.get(reply.id)?.chunks ?? []
    const elsewhere = chunks.find((chunk) => chunk.id !== home && changed.includes(chunk.id))
    return fix === null || elsewhere === undefined ? [] : [{ commit: fix.commit, chunk: elsewhere.id, num: elsewhere.num }]
  })

export const changeView = (input: {
  readonly branch: string | null
  readonly base: { readonly ref: string; readonly sha: CommitSha }
  readonly head: CommitSha
  readonly untracked: ReadonlyArray<FilePath>
  readonly stack: Stack
  readonly plan: Plan | null
  readonly facts: ReviewFacts
  readonly chat: ReadonlyArray<ChatMessage>
  readonly interdiffs: ReadonlyMap<ChunkId, Counts | null>
  readonly places: ReadonlyMap<CommentId, Placement>
  readonly fixes: ReadonlyMap<ReplyId, FixedBy>
  readonly presence: Presence
  readonly github: ReadonlyMap<PrNumber, Fetched>
  readonly settings: DiffSettings
}): ChangeView => {
  const { facts } = input
  const files = input.stack.chunks.flatMap((chunk) => chunk.files)
  const chunks = input.stack.chunks.map((chunk, index): ChunkSummary => ({
    id: chunk.id,
    hash: chunk.hash,
    num: index + 1,
    title: chunk.title,
    summary: chunk.summary,
    dependsOn: chunk.dependsOn,
    files: chunk.files.map(fileSummary),
    review: chunkReview(chunk, facts.approvals, input.interdiffs),
    ...lineCounts(chunk.files)
  }))
  const resolved = new Set(facts.resolved)
  const outdated = new Set(facts.outdated)
  const comments = facts.comments.map((comment): CommentView => {
    const thread = {
      place: input.places.get(comment.id)?.exact ?? null,
      near: input.places.get(comment.id)?.near ?? null,
      outdated: outdated.has(comment.id),
      resolved: resolved.has(comment.id),
      replies: facts.replies.filter((reply) => reply.comment === comment.id),
      handed: facts.handed.filter((handing) => handing.comment === comment.id)
    }
    const state = commentState(thread)
    const home = placeOf(state)?.chunk ?? comment.chunk
    const paths = fixPathsOf({ path: comment.path, state })
    return {
      ...comment,
      replies: thread.replies,
      state,
      unsent: needsSend(thread, state),
      deletable: canDelete(thread),
      fixedIn: fixedElsewhere(thread.replies, home, input.fixes, chunks),
      fixes: thread.replies.flatMap((reply) => {
        const fixed = input.fixes.get(reply.id)
        return fixed === undefined ? [] : [fixSize(reply.id, fixed.files, paths)]
      })
    }
  })
  const { session } = facts
  const prs = prViews({
    shipped: facts.shipped,
    pushes: facts.pushes,
    described: facts.described,
    chunks,
    base: input.base.sha,
    baseRef: input.base.ref,
    github: input.github
  })
  return {
    branch: input.branch,
    base: input.base,
    head: input.head,
    untracked: input.untracked,
    chunker: input.plan === null ? { _tag: "PerFile" } : { _tag: "Plan", agent: input.plan.agent ?? "agent" },
    overview: input.plan?.overview ?? null,
    chunks,
    totals: { files: new Set(files.map((file) => file.path)).size, ...lineCounts(files) },
    progress: progress(chunks),
    comments,
    unsent: comments.filter((comment) => comment.unsent).length,
    chat: chatEntries(input.chat),
    session: session === null ? null : sessionView(session, input.presence),
    prs,
    verdict: verdict(prs, chunks),
    settings: input.settings,
    lastVisit: facts.lastVisit
  }
}

const untouched = (view: ChangeView) =>
  view.comments.length === 0 && view.chunks.every((chunk) => chunk.review._tag === "Unreviewed")

const stillShown = (view: ChangeView, page: Page) =>
  page._tag === "Overview" ? view.overview !== null : view.chunks.some((chunk) => chunk.id === page.id)

const chunkPage = (id: ChunkId): Page => ({ _tag: "Chunk", id })

export const landing = (view: ChangeView): Page | undefined => {
  const first = view.chunks[0]
  if (first === undefined) return undefined
  if (view.overview !== null && view.lastVisit === null && untouched(view)) return { _tag: "Overview" }
  const withComments = view.chunks.find((chunk) => openCommentsIn(view.comments, chunk.id) > 0)
  if (withComments !== undefined) return chunkPage(withComments.id)
  if (allApproved(view.chunks) && view.lastVisit !== null && stillShown(view, view.lastVisit)) return view.lastVisit
  return chunkPage(firstToApprove(view.chunks) ?? first.id)
}

export const fromRemovedChunks = (view: ChangeView): ReadonlyArray<CommentView> =>
  view.comments.filter((comment) => !view.chunks.some((chunk) => chunk.id === shownIn(comment)))

export interface ThreadGroup {
  readonly chunk: ChunkSummary | null
  readonly open: ReadonlyArray<CommentView>
  readonly resolved: ReadonlyArray<CommentView>
}

const inState = (comments: ReadonlyArray<CommentView>, tag: CommentView["state"]["_tag"]) =>
  comments.filter((comment) => comment.state._tag === tag)

const threadGroup = (chunk: ChunkSummary | null, comments: ReadonlyArray<CommentView>): ThreadGroup => ({
  chunk,
  open: [...comments.filter((comment) => isOpen(comment.state)), ...inState(comments, "Outdated")],
  resolved: inState(comments, "Resolved")
})

export const threadGroups = (view: ChangeView): ReadonlyArray<ThreadGroup> =>
  [
    ...view.chunks.map((chunk) => threadGroup(chunk, view.comments.filter((comment) => shownIn(comment) === chunk.id))),
    threadGroup(null, fromRemovedChunks(view))
  ].filter((group) => group.open.length + group.resolved.length > 0)

export const openThreads = (view: ChangeView) =>
  threadGroups(view).flatMap((group) => group.open).filter((comment) => isOpen(comment.state)).length

export type ThreadLabel = "unsent" | "open" | "sent" | "asked" | "addressed" | "outdated" | "resolved"

export const threadLabel = (comment: CommentView): ThreadLabel => {
  if (comment.unsent) return "unsent"
  switch (comment.state._tag) {
    case "Open":
      return "open"
    case "Sent":
      return "sent"
    case "Asked":
      return "asked"
    case "Addressed":
      return "addressed"
    case "Outdated":
      return "outdated"
    case "Resolved":
      return "resolved"
  }
}

const samePage = (a: Page, b: Page) =>
  a._tag === "Overview" ? b._tag === "Overview" : b._tag === "Chunk" && b.id === a.id

export const removedHome = (view: ChangeView): Page | undefined => {
  const first = view.chunks[0]
  if (view.overview !== null) return { _tag: "Overview" }
  return first === undefined ? undefined : chunkPage(first.id)
}

export interface ChatLine extends ChatEntry {
  readonly from: Page | null
}

export const chatOn = (view: ChangeView, page: Page): ReadonlyArray<ChatLine> => {
  const home = removedHome(view)
  const isHome = home !== undefined && samePage(home, page)
  return view.chat.flatMap((entry): ReadonlyArray<ChatLine> => {
    if (samePage(entry.on, page)) return [{ ...entry, from: null }]
    return isHome && !stillShown(view, entry.on) ? [{ ...entry, from: entry.on }] : []
  })
}

export const listeningAgent = (view: ChangeView) =>
  view.session !== null && view.session.status._tag !== "Ended" ? view.session.agent : null

export const readOnly = (view: ChangeView) =>
  view.verdict._tag === "Locked" ? `${view.verdict.reason}: the review is read-only` : null

export const changeAt = (view: ChangeView) => ({ branch: view.branch, base: view.base.ref, head: view.head })

export const neighbour = <C extends { readonly id: ChunkId }>(
  chunks: ReadonlyArray<C>,
  current: ChunkId | null,
  step: 1 | -1
): C | undefined => {
  const index = chunks.findIndex((chunk) => chunk.id === current)
  const target = index === -1 ? chunks[0] : chunks[Math.min(Math.max(index + step, 0), chunks.length - 1)]
  return target?.id === current ? undefined : target
}
