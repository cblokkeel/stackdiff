import { Schema } from "effect"
import type { FileDiff, Hunk } from "./diff"
import { ChunkId, CommitSha, ContentHash, FilePath, PrNumber, PushId, ShipId } from "./ids"
import type { ChunkReview } from "./review"
import type { Chunk } from "./stack"

export const Cover = Schema.Union([
  Schema.TaggedStruct("Chunks", { ids: Schema.Array(ChunkId) }),
  Schema.TaggedStruct("Branch", {})
])
export type Cover = typeof Cover.Type

export const Shipped = Schema.Struct({
  id: ShipId,
  number: PrNumber,
  url: Schema.String,
  head: Schema.String,
  cover: Cover
})
export type Shipped = typeof Shipped.Type

export const ChunkAt = Schema.Struct({ chunk: ChunkId, hash: ContentHash })
export type ChunkAt = typeof ChunkAt.Type

export const Pushed = Schema.Struct({
  id: PushId,
  pr: ShipId,
  commit: CommitSha,
  onto: Schema.String,
  on: CommitSha,
  built: CommitSha,
  hashes: Schema.Array(ChunkAt)
})
export type Pushed = typeof Pushed.Type

export const GitHubPr = Schema.Struct({
  number: PrNumber,
  state: Schema.Literals(["open", "closed", "merged"]),
  draft: Schema.Boolean,
  decision: Schema.Literals(["none", "approved", "changes_requested"]),
  comments: Schema.Int
})
export type GitHubPr = typeof GitHubPr.Type

export const PrStatus = Schema.Union([
  Schema.TaggedStruct("Draft", {}),
  Schema.TaggedStruct("Published", {}),
  Schema.TaggedStruct("WaitingForChanges", { comments: Schema.Int }),
  Schema.TaggedStruct("Approved", {}),
  Schema.TaggedStruct("Merged", {}),
  Schema.TaggedStruct("Closed", {})
])
export type PrStatus = typeof PrStatus.Type

export const prStatus = (pr: GitHubPr): PrStatus => {
  if (pr.state === "merged") return { _tag: "Merged" }
  if (pr.state === "closed") return { _tag: "Closed" }
  if (pr.decision === "approved") return { _tag: "Approved" }
  if (pr.decision === "changes_requested" || pr.comments > 0) return { _tag: "WaitingForChanges", comments: pr.comments }
  return pr.draft ? { _tag: "Draft" } : { _tag: "Published" }
}

export const NextStep = Schema.Union([
  Schema.TaggedStruct("None", {}),
  Schema.TaggedStruct("Push", {}),
  Schema.TaggedStruct("Retarget", { onto: Schema.String })
])
export type NextStep = typeof NextStep.Type

export const PrView = Schema.Struct({
  number: PrNumber,
  url: Schema.String,
  head: Schema.String,
  commit: CommitSha,
  chunks: Schema.Array(ChunkId),
  status: Schema.NullOr(PrStatus),
  unreachable: Schema.NullOr(Schema.String),
  next: NextStep
})
export type PrView = typeof PrView.Type

export const Verdict = Schema.Union([
  Schema.TaggedStruct("Open", {}),
  Schema.TaggedStruct("Locked", { reason: Schema.String })
])
export type Verdict = typeof Verdict.Type

export interface Fetched {
  readonly pr: GitHubPr | null
  readonly unreachable: string | null
}

interface Hashed {
  readonly id: ChunkId
  readonly hash: ContentHash
}

export const trunkOf = (baseRef: string) => baseRef.replace(/^(refs\/remotes\/)?origin\//, "")

const isMerged = (pr: { readonly status: PrStatus | null }) => pr.status?._tag === "Merged"

const isClosed = (pr: { readonly status: PrStatus | null }) => pr.status?._tag === "Closed"

export const notClosed = <P extends { readonly status: PrStatus | null }>(prs: ReadonlyArray<P>) =>
  prs.filter((pr) => !isClosed(pr))

export const prsUnder = <P extends { readonly status: PrStatus | null; readonly head: string }>(
  below: ReadonlyArray<P>,
  onto: string
) => below.filter((pr) => !isClosed(pr) || pr.head === onto)

export const isFinished = (pr: { readonly status: PrStatus | null }) =>
  pr.status?._tag === "Merged" || pr.status?._tag === "Closed"

export const lastUnmerged = <P extends { readonly status: PrStatus | null }>(prs: ReadonlyArray<P>) =>
  prs.findLast((pr) => !isMerged(pr))

const ontoBelow = (below: ReadonlyArray<{ readonly head: string; readonly status: PrStatus | null }>, trunk: string) =>
  lastUnmerged(below)?.head ?? trunk

const behind = (cover: Cover, last: Pushed, chunks: ReadonlyArray<Hashed>, head: CommitSha) => {
  if (cover._tag === "Branch") return last.commit !== head
  return cover.ids.some((id) =>
    chunks.find((chunk) => chunk.id === id)?.hash !== last.hashes.find((at) => at.chunk === id)?.hash
  )
}

export const prViews = (input: {
  readonly shipped: ReadonlyArray<Shipped>
  readonly pushes: ReadonlyArray<Pushed>
  readonly chunks: ReadonlyArray<Hashed>
  readonly head: CommitSha
  readonly base: CommitSha
  readonly baseRef: string
  readonly github: ReadonlyMap<PrNumber, Fetched>
}): ReadonlyArray<PrView> => {
  const views: Array<PrView & { readonly behind: boolean }> = []
  for (const shipped of input.shipped) {
    const last = input.pushes.findLast((push) => push.pr === shipped.id)
    if (last === undefined) continue
    const fetched = input.github.get(shipped.number)
    const status = fetched?.pr == null ? null : prStatus(fetched.pr)
    const under = prsUnder(views, last.onto)
    const onBase = under.every(isMerged)
    const isBehind = behind(shipped.cover, last, input.chunks, input.head) || (onBase && last.on !== input.base)
    const onto = ontoBelow(under, trunkOf(input.baseRef))
    const lowerBehind = views.some((view) => view.behind && !isFinished(view))
    const next: NextStep = isFinished({ status })
      ? { _tag: "None" }
      : onto !== last.onto
      ? { _tag: "Retarget", onto }
      : isBehind && !lowerBehind
      ? { _tag: "Push" }
      : { _tag: "None" }
    views.push({
      number: shipped.number,
      url: shipped.url,
      head: shipped.head,
      commit: last.commit,
      chunks: shipped.cover._tag === "Branch" ? input.chunks.map((chunk) => chunk.id) : shipped.cover.ids,
      status,
      unreachable: fetched?.unreachable ?? null,
      next,
      behind: isBehind
    })
  }
  return views.map(({ behind: _, ...view }) => view)
}

export const prOf = (prs: ReadonlyArray<PrView>, chunk: ChunkId) => prs.findLast((pr) => pr.chunks.includes(chunk))

export const verdict = (prs: ReadonlyArray<PrView>, chunks: ReadonlyArray<{ readonly id: ChunkId }>): Verdict => {
  const finished = prs.filter(isFinished)
  const owners = chunks.map((chunk) => prOf(prs, chunk.id))
  if (finished.length === 0 || !owners.every((pr) => pr !== undefined && isFinished(pr))) return { _tag: "Open" }
  const allMerged = finished.every(isMerged)
  const [only] = finished
  if (finished.length === 1 && only !== undefined) {
    return { _tag: "Locked", reason: `#${only.number} ${allMerged ? "merged" : "closed"}` }
  }
  return { _tag: "Locked", reason: `${finished.length} PRs ${allMerged ? "merged" : "merged or closed"}` }
}

interface Shippable {
  readonly id: ChunkId
  readonly num: number
  readonly title: string
  readonly summary: string | null
  readonly dependsOn: ReadonlyArray<ChunkId>
  readonly review: ChunkReview
}

export const unshipped = <C extends { readonly id: ChunkId }>(chunks: ReadonlyArray<C>, prs: ReadonlyArray<PrView>) =>
  chunks.filter((chunk) => prOf(notClosed(prs), chunk.id) === undefined)

const closure = (
  chunks: ReadonlyArray<Pick<Shippable, "id" | "dependsOn">>,
  start: ReadonlyArray<ChunkId>,
  next: (id: ChunkId) => ReadonlyArray<ChunkId>
) => {
  const reached = new Set<ChunkId>()
  const visit = (id: ChunkId) => {
    if (reached.has(id) || !chunks.some((chunk) => chunk.id === id)) return
    reached.add(id)
    next(id).forEach(visit)
  }
  start.forEach(visit)
  return reached
}

const dependenciesOf = (chunks: ReadonlyArray<Pick<Shippable, "id" | "dependsOn">>) => (id: ChunkId) =>
  chunks.find((chunk) => chunk.id === id)?.dependsOn ?? []

const dependentsOf = (chunks: ReadonlyArray<Pick<Shippable, "id" | "dependsOn">>) => (id: ChunkId) =>
  chunks.filter((chunk) => chunk.dependsOn.includes(id)).map((chunk) => chunk.id)

const inRailOrder = (chunks: ReadonlyArray<{ readonly id: ChunkId }>, ids: ReadonlySet<ChunkId>) =>
  chunks.filter((chunk) => ids.has(chunk.id)).map((chunk) => chunk.id)

export const initialTicks = (chunks: ReadonlyArray<Pick<Shippable, "id" | "dependsOn" | "review">>) => {
  const reviewed = chunks.filter((chunk) => chunk.review._tag === "Reviewed").map((chunk) => chunk.id)
  return inRailOrder(chunks, closure(chunks, reviewed, dependenciesOf(chunks)))
}

export const shipSelection = (
  chunks: ReadonlyArray<Pick<Shippable, "id" | "dependsOn">>,
  ticked: ReadonlyArray<ChunkId>,
  toggle: ChunkId
): ReadonlyArray<ChunkId> => {
  if (ticked.includes(toggle)) {
    const dropped = closure(chunks, [toggle], dependentsOf(chunks))
    return inRailOrder(chunks, new Set(ticked.filter((id) => !dropped.has(id))))
  }
  return inRailOrder(chunks, new Set([...ticked, ...closure(chunks, [toggle], dependenciesOf(chunks))]))
}

export const isClosedSelection = (chunks: ReadonlyArray<Pick<Shippable, "id" | "dependsOn">>, ticked: ReadonlyArray<ChunkId>) =>
  ticked.length > 0 &&
  ticked.every((id) => chunks.some((chunk) => chunk.id === id)) &&
  closure(chunks, ticked, dependenciesOf(chunks)).size === new Set(ticked).size

export const neededBy = (
  chunks: ReadonlyArray<Pick<Shippable, "id" | "dependsOn" | "review" | "num">>,
  ticked: ReadonlyArray<ChunkId>
): ReadonlyMap<ChunkId, number> =>
  new Map(chunks.flatMap((chunk) => {
    if (!ticked.includes(chunk.id) || chunk.review._tag === "Reviewed") return []
    const dependent = chunks.find((other) => ticked.includes(other.id) && other.dependsOn.includes(chunk.id))
    return dependent === undefined ? [] : [[chunk.id, dependent.num] as const]
  }))

const twoDigits = (num: number) => String(num).padStart(2, "0")

export const numberRanges = (nums: ReadonlyArray<number>) => {
  const runs: Array<Array<number>> = []
  for (const num of nums.toSorted((a, b) => a - b)) {
    const run = runs.at(-1)
    if (run !== undefined && run.at(-1) === num - 1) run.push(num)
    else runs.push([num])
  }
  return runs
    .map((run) => run.length === 1 ? twoDigits(run[0]!) : `${twoDigits(run[0]!)}–${twoDigits(run.at(-1)!)}`)
    .join(", ")
}

const titleLimit = 72

export const draftPr = (ticked: ReadonlyArray<Pick<Shippable, "num" | "title" | "summary">>, total: number) => {
  const joined = ticked.map((chunk) => chunk.title).join("; ")
  const [first] = ticked
  const title = first === undefined
    ? ""
    : ticked.length === 1 || joined.length <= titleLimit
    ? joined
    : `${first.title} and ${ticked.length - 1} more`
  const lead = ticked.length === total
    ? `Ships all ${total} chunks of this stack.`
    : `Ships ${ticked.length} of the ${total} chunks in this stack.`
  const bullets = ticked.map((chunk) => {
    const gist = chunk.summary?.split("\n")[0]
    return `- ${chunk.title} (${twoDigits(chunk.num)})${gist === undefined ? "" : `: ${gist}`}`
  })
  return { title, body: [lead, "", ...bullets].join("\n") }
}

export const ShipTarget = Schema.Union([
  Schema.TaggedStruct("WholeBranch", { branch: Schema.String, onto: Schema.String }),
  Schema.TaggedStruct("Slice", { branch: Schema.String, onto: Schema.String, on: Schema.NullOr(CommitSha) })
])
export type ShipTarget = typeof ShipTarget.Type

export const shipTarget = (input: {
  readonly branch: string
  readonly baseRef: string
  readonly prs: ReadonlyArray<PrView>
  readonly chunks: number
  readonly ticked: number
}): ShipTarget => {
  const stack = notClosed(input.prs)
  const onto = ontoBelow(stack, trunkOf(input.baseRef))
  if (input.prs.length === 0 && input.ticked === input.chunks) return { _tag: "WholeBranch", branch: input.branch, onto }
  return {
    _tag: "Slice",
    branch: `${input.branch}-${input.prs.length + 1}`,
    onto,
    on: stack.at(-1)?.commit ?? null
  }
}

export const shipBlocked = (view: {
  readonly branch: string | null
  readonly prs: ReadonlyArray<PrView>
  readonly chunks: ReadonlyArray<{ readonly id: ChunkId; readonly review: ChunkReview }>
}): string | null => {
  if (view.branch === null) return "Check out a branch to open a PR"
  for (const pr of view.prs) {
    if (pr.next._tag === "Push") return `Push #${pr.number} first`
    if (pr.next._tag === "Retarget") return `Restack #${pr.number} onto ${pr.next.onto} first`
  }
  const reviewed = unshipped(view.chunks, view.prs).some((chunk) => chunk.review._tag === "Reviewed")
  return reviewed ? null : "Review a chunk first"
}

export type SliceFile =
  | { readonly _tag: "FromHead"; readonly path: FilePath; readonly drop: FilePath | null }
  | { readonly _tag: "Removed"; readonly path: FilePath }
  | {
    readonly _tag: "Applied"
    readonly path: FilePath
    readonly from: FilePath | null
    readonly drop: FilePath | null
    readonly hunks: ReadonlyArray<Hunk>
  }

const baseSide = (file: FileDiff): FilePath | null => {
  switch (file._tag) {
    case "Added":
      return null
    case "Renamed":
      return file.from
    case "Modified":
    case "Deleted":
      return file.path
  }
}

const dropped = (file: FileDiff): FilePath | null => file._tag === "Renamed" ? file.from : null

const byPosition = (a: Hunk, b: Hunk) => a.oldStart - b.oldStart || a.newStart - b.newStart

export const sliceFiles = (chunks: ReadonlyArray<Chunk>, shipping: ReadonlyArray<ChunkId>): ReadonlyArray<SliceFile> => {
  const pieces = chunks.flatMap((chunk) => chunk.files.map((file) => ({ owner: chunk.id, file })))
  const paths = [...new Set(pieces.filter((piece) => shipping.includes(piece.owner)).map((piece) => piece.file.path))]
  return paths.map((path): SliceFile => {
    const all = pieces.filter((piece) => piece.file.path === path)
    const shipped = all.filter((piece) => shipping.includes(piece.owner))
    const file = shipped[0]!.file
    if (shipped.length === all.length) {
      return file._tag === "Deleted" ? { _tag: "Removed", path } : { _tag: "FromHead", path, drop: dropped(file) }
    }
    return {
      _tag: "Applied",
      path,
      from: baseSide(file),
      drop: dropped(file),
      hunks: shipped.flatMap((piece) => piece.file.hunks).toSorted(byPosition)
    }
  })
}

const endsWithNewline = (text: string) => text === "" || text.endsWith("\n")

export const applyHunks = (base: string, hunks: ReadonlyArray<Hunk>, head: string | null): string | null => {
  const lines = base === "" ? [] : (endsWithNewline(base) ? base.slice(0, -1) : base).split("\n")
  const out: Array<string> = []
  let at = 0
  let reachesEnd = base === ""
  for (const hunk of hunks) {
    const copyUntil = hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart - 1
    if (copyUntil < at || copyUntil > lines.length) return null
    out.push(...lines.slice(at, copyUntil))
    at = copyUntil
    for (const line of hunk.lines) {
      if (line.kind === "add") {
        out.push(line.text)
        continue
      }
      if (lines[at] !== line.text) return null
      if (line.kind === "context") out.push(line.text)
      else if (at === lines.length - 1) reachesEnd = true
      at++
    }
  }
  out.push(...lines.slice(at))
  const finalNewline = reachesEnd && head !== null ? endsWithNewline(head) : endsWithNewline(base)
  return out.length === 0 ? "" : `${out.join("\n")}${finalNewline ? "\n" : ""}`
}

export const Tool = Schema.Literals(["graphite", "gh-stack", "git"])
export type Tool = typeof Tool.Type

export const StackToolSetting = Schema.Literals(["detect", ...Tool.literals])
export type StackToolSetting = typeof StackToolSetting.Type

export interface ToolSignals {
  readonly graphiteRepo: boolean
  readonly ghStackInstalled: boolean
  readonly ghStackRepo: boolean
}

export const pickTool = (setting: StackToolSetting, signals: ToolSignals): Tool => {
  if (setting !== "detect") return setting
  if (signals.graphiteRepo) return "graphite"
  return signals.ghStackInstalled && signals.ghStackRepo ? "gh-stack" : "git"
}

export class PrActionFailed extends Schema.TaggedError<PrActionFailed>()("PrActionFailed", {
  action: Schema.Literals(["open", "push", "retarget", "status"]),
  reason: Schema.String
}, { httpApiStatus: 502 }) {}
