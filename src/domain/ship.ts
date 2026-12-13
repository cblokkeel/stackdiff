import { Effect, Result, Schema } from "effect"
import { pathOnSide } from "./comments"
import type { FileDiff, Hunk } from "./diff"
import { ChunkId, CommitSha, ContentHash, FilePath, PrNumber, PushId, ShipId } from "./ids"
import type { ChunkReview } from "./review"
import type { SessionView } from "./session"
import type { Chunk } from "./stack"

export const Shipped = Schema.Struct({
  id: ShipId,
  number: PrNumber,
  url: Schema.String,
  head: Schema.String,
  chunk: ChunkId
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
  chunk: ChunkId,
  status: Schema.NullOr(PrStatus),
  unreachable: Schema.NullOr(Schema.String),
  next: NextStep,
  described: Schema.Boolean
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

const behind = (chunk: ChunkId, last: Pushed, chunks: ReadonlyArray<Hashed>) =>
  chunks.find((candidate) => candidate.id === chunk)?.hash !== last.hashes.find((at) => at.chunk === chunk)?.hash

export const prViews = (input: {
  readonly shipped: ReadonlyArray<Shipped>
  readonly pushes: ReadonlyArray<Pushed>
  readonly described: ReadonlyArray<ShipId>
  readonly chunks: ReadonlyArray<Hashed>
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
    const builtOn = lastUnmerged(under)?.commit ?? input.base
    const isBehind = behind(shipped.chunk, last, input.chunks) || last.on !== builtOn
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
      chunk: shipped.chunk,
      status,
      unreachable: fetched?.unreachable ?? null,
      next,
      described: input.described.includes(shipped.id),
      behind: isBehind
    })
  }
  return views.map(({ behind: _, ...view }) => view)
}

export const prOf = (prs: ReadonlyArray<PrView>, chunk: ChunkId) => prs.findLast((pr) => pr.chunk === chunk)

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
  readonly review: ChunkReview
}

export const unshipped = <C extends { readonly id: ChunkId }>(chunks: ReadonlyArray<C>, prs: ReadonlyArray<PrView>) =>
  chunks.filter((chunk) => prOf(notClosed(prs), chunk.id) === undefined)

export const approvedPrefix = <C extends Pick<Shippable, "review">>(chunks: ReadonlyArray<C>): ReadonlyArray<C> => {
  const gap = chunks.findIndex((chunk) => chunk.review._tag !== "Approved")
  return gap === -1 ? chunks : chunks.slice(0, gap)
}

const toShip = <C extends Shippable>(chunks: ReadonlyArray<C>, prs: ReadonlyArray<PrView>) =>
  unshipped(approvedPrefix(chunks), prs)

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

const slug = (chunk: ChunkId) => chunk.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

const field = /\{(chunk|n)\}/g

const templateProblem = (text: string) => {
  if (text.trim() === "") return "Write a branch name template"
  const rest = text.replace(field, "")
  const unknown = /\{([^{}]*)\}/.exec(rest)
  if (unknown !== null) return `{${unknown[1]}} is not a field: use {chunk} or {n}`
  if (/[{}]/.test(rest)) return "Close every { with a }"
  return rest === text ? "Use {chunk} or {n}, so each PR gets its own branch" : undefined
}

export const BranchTemplate = Schema.String.check(Schema.makeFilter((text: string) => templateProblem(text) ?? true)).pipe(
  Schema.brand("BranchTemplate")
)
export type BranchTemplate = typeof BranchTemplate.Type

export const parseTemplate = (text: string): Result.Result<BranchTemplate, string> => {
  const problem = templateProblem(text)
  return problem === undefined ? Result.succeed(BranchTemplate.make(text)) : Result.fail(problem)
}

export const BranchName = Schema.String.pipe(Schema.brand("BranchName"))
export type BranchName = typeof BranchName.Type

const forbidden = /[\u0000-\u0020\u007f~^:?*[\\]|\.\.|@\{/

export const isBranchName = (name: string) =>
  name !== "@" && !name.startsWith("-") && !name.endsWith(".") && !forbidden.test(name) &&
  name.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"))

const freeName = (name: string, taken: ReadonlyArray<string>) => {
  const free = (attempt: number): string => {
    const candidate = attempt === 1 ? name : `${name}-${attempt}`
    return taken.includes(candidate) ? free(attempt + 1) : candidate
  }
  return free(1)
}

export const branchNames = (template: BranchTemplate, input: {
  readonly branch: string
  readonly baseRef: string
  readonly prs: ReadonlyArray<{ readonly head: string }>
  readonly chunks: ReadonlyArray<{ readonly id: ChunkId; readonly num: number }>
}): Result.Result<ReadonlyArray<BranchName>, string> => {
  if (input.chunks.length === 0) return Result.succeed([])
  const trunk = trunkOf(input.baseRef)
  const taken = input.prs.map((pr) => pr.head)
  const rendered = input.chunks.map((chunk) => {
    const values = { chunk: slug(chunk.id), n: twoDigits(chunk.num) }
    return template.replace(field, (_, name: keyof typeof values) => values[name])
  })
  const invalid = rendered.find((name) => !isBranchName(name))
  if (invalid !== undefined) return Result.fail(`${invalid} is not a valid branch name`)
  const twice = rendered.find((name, index) => rendered.indexOf(name) !== index)
  if (twice !== undefined) return Result.fail(`Two PRs would both use ${twice}`)
  const named = rendered.reduce<ReadonlyArray<BranchName>>(
    (free, name) => [...free, BranchName.make(freeName(name, [...taken, ...free]))],
    []
  )
  if (named.includes(BranchName.make(input.branch))) return Result.fail(`${input.branch} is the branch you are on`)
  if (named.includes(BranchName.make(trunk))) return Result.fail(`${trunk} is the base branch`)
  return Result.succeed(named)
}

export interface Onto {
  readonly branch: string
  readonly num: number | null
}

export const shipPlan = <C extends Shippable>(input: {
  readonly branch: string
  readonly baseRef: string
  readonly chunks: ReadonlyArray<C>
  readonly prs: ReadonlyArray<PrView>
}) => {
  const shipping = toShip(input.chunks, input.prs)
  const top = lastUnmerged(notClosed(input.prs))
  const bottom: Onto = top === undefined
    ? { branch: trunkOf(input.baseRef), num: null }
    : { branch: top.head, num: input.chunks.find((chunk) => chunk.id === top.chunk)?.num ?? null }
  return {
    shipping,
    bottom,
    later: unshipped(input.chunks, input.prs).filter((chunk) => !shipping.includes(chunk))
  }
}

export interface Level {
  readonly number: PrNumber
  readonly branch: string
  readonly chunk: ChunkId
  readonly below: ReadonlyArray<ChunkId>
  readonly lease: CommitSha
}

export const rebuiltBy = (prs: ReadonlyArray<PrView>, number: PrNumber) => {
  const index = prs.findIndex((pr) => pr.number === number)
  return index === -1 ? [] : prs.slice(index).filter((pr) => !isFinished(pr))
}

export const rebuildFrom = (prs: ReadonlyArray<PrView>, number: PrNumber, onto: string) => {
  const index = prs.findIndex((pr) => pr.number === number)
  if (index === -1) return { on: null, levels: [] }
  const under = prsUnder(prs.slice(0, index), onto)
  const chain = rebuiltBy(prs, number)
  return {
    on: lastUnmerged(under) ?? null,
    levels: chain.map((pr, at): Level => ({
      number: pr.number,
      branch: pr.head,
      chunk: pr.chunk,
      below: [...under, ...chain.slice(0, at)].map((below) => below.chunk),
      lease: pr.commit
    }))
  }
}

export const waitingPr = (prs: ReadonlyArray<PrView>) => prs.find((pr) => pr.next._tag !== "None")

export const rebuiltChunks = <C extends { readonly id: ChunkId }>(
  chunks: ReadonlyArray<C>,
  prs: ReadonlyArray<PrView>,
  number: PrNumber
) => {
  const rebuilt = rebuiltBy(prs, number).map((pr) => pr.chunk)
  return chunks.filter((chunk) => rebuilt.includes(chunk.id))
}

export const nextStepLabel = (
  chunks: ReadonlyArray<{ readonly id: ChunkId; readonly num: number }>,
  prs: ReadonlyArray<PrView>,
  pr: PrView
) => {
  const verb = pr.next._tag === "Retarget" ? "Restack" : "Push"
  const nums = numberRanges(rebuiltChunks(chunks, prs, pr.number).map((chunk) => chunk.num))
  return `${verb} ${nums === "" ? `#${pr.number}` : nums}`
}

export const prText = (chunk: {
  readonly title: string
  readonly summary: string | null
  readonly files: ReadonlyArray<{ readonly path: string }>
}) => ({
  title: chunk.title,
  body: chunk.summary ?? `Changes ${chunk.files.map((file) => `\`${file.path}\``).join(", ")}.`
})

const titleField = /\{title\}/g

const titleTemplateProblem = (text: string) => {
  const rest = text.replace(titleField, "")
  const unknown = /\{([^{}]*)\}/.exec(rest)
  if (unknown !== null) return `{${unknown[1]}} is not a field: use {title}`
  return /[{}]/.test(rest) ? "Close every { with a }" : undefined
}

export const TitleTemplate = Schema.String.check(Schema.makeFilter((text: string) => titleTemplateProblem(text) ?? true)).pipe(
  Schema.brand("TitleTemplate")
)
export type TitleTemplate = typeof TitleTemplate.Type

export const parseTitleTemplate = (text: string): Result.Result<TitleTemplate, string> => {
  const problem = titleTemplateProblem(text)
  return problem === undefined ? Result.succeed(TitleTemplate.make(text)) : Result.fail(problem)
}

export const prTitle = (template: TitleTemplate, chunk: { readonly title: string }) =>
  template.trim() === "" ? chunk.title : template.replace(titleField, () => chunk.title)

export const commitMessage = (chunk: Parameters<typeof prText>[0]) => {
  const { title, body } = prText(chunk)
  return `${title}\n\n${body}`
}

export const shipBlocked = (view: {
  readonly branch: string | null
  readonly prs: ReadonlyArray<PrView>
  readonly chunks: ReadonlyArray<Shippable>
}): string | null => {
  if (view.branch === null) return "Check out a branch to open a PR"
  for (const pr of view.prs) {
    if (pr.next._tag === "Push") return `Push #${pr.number} first`
    if (pr.next._tag === "Retarget") return `Restack #${pr.number} onto ${pr.next.onto} first`
  }
  if (unshipped(view.chunks, view.prs).length === 0) return "Nothing left to ship"
  const gap = view.chunks.find((chunk) => chunk.review._tag !== "Approved")
  return gap === undefined || toShip(view.chunks, view.prs).length > 0 ? null : `Approve ${twoDigits(gap.num)} first`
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
      from: pathOnSide(file, "old"),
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

export const StackToolSetting = Schema.Literals(["auto", ...Tool.literals])
export type StackToolSetting = typeof StackToolSetting.Type

export const ShipSettings = Schema.Struct({
  tool: StackToolSetting,
  branchTemplate: BranchTemplate,
  titleTemplate: TitleTemplate.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  instructions: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("")))
})
export type ShipSettings = typeof ShipSettings.Type

export const defaultShipSettings: ShipSettings = {
  tool: "auto",
  branchTemplate: BranchTemplate.make("{chunk}"),
  titleTemplate: TitleTemplate.make(""),
  instructions: ""
}

export const Readiness = Schema.Union([
  Schema.TaggedStruct("Ready", {}),
  Schema.TaggedStruct("Blocked", { reason: Schema.String })
])
export type Readiness = typeof Readiness.Type

export const ToolChoices = Schema.Struct({ readiness: Schema.Record(Tool, Readiness), auto: Tool })
export type ToolChoices = typeof ToolChoices.Type

export interface ToolSignals {
  readonly gt: boolean
  readonly graphiteRepo: boolean
  readonly gh: boolean
  readonly ghStack: boolean
  readonly ghStackRepo: boolean
}

const needing = (...needs: ReadonlyArray<readonly [boolean, string]>): Readiness => {
  const missing = needs.find(([met]) => !met)
  return missing === undefined ? { _tag: "Ready" } : { _tag: "Blocked", reason: missing[1] }
}

export const toolChoices = (signals: ToolSignals): ToolChoices => {
  const gh = [signals.gh, "gh not installed"] as const
  const readiness = {
    graphite: needing([signals.gt, "gt not installed"], [signals.graphiteRepo, "run `gt init` in this repo first"], gh),
    "gh-stack": needing(gh, [signals.ghStack, "gh stack extension not installed"]),
    git: needing(gh)
  }
  const auto: Tool = readiness.graphite._tag === "Ready"
    ? "graphite"
    : readiness["gh-stack"]._tag === "Ready" && signals.ghStackRepo
    ? "gh-stack"
    : "git"
  return { readiness, auto }
}

export const toolFor = (setting: StackToolSetting, choices: ToolChoices) => {
  const tool = setting === "auto" ? choices.auto : setting
  return { tool, readiness: choices.readiness[tool] }
}

const githubPr = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)$/

export const graphiteLink = (githubUrl: string) => {
  const match = githubPr.exec(githubUrl)
  return match === null ? githubUrl : `https://app.graphite.com/github/pr/${match[1]}/${match[2]}/${match[3]}`
}

export const PrToDescribe = Schema.Struct({
  number: PrNumber,
  branch: Schema.String,
  chunk: ChunkId,
  title: Schema.String,
  summary: Schema.NullOr(Schema.String),
  files: Schema.Array(FilePath)
})
export type PrToDescribe = typeof PrToDescribe.Type

export const undescribed = <P extends { readonly described: boolean; readonly status: PrStatus | null }>(prs: ReadonlyArray<P>) =>
  prs.filter((pr) => !pr.described && !isFinished(pr))

export const prsToDescribe = (
  prs: ReadonlyArray<PrView>,
  chunks: ReadonlyArray<{
    readonly id: ChunkId
    readonly title: string
    readonly summary: string | null
    readonly files: ReadonlyArray<{ readonly path: FilePath }>
  }>
): ReadonlyArray<PrToDescribe> =>
  undescribed(prs).flatMap((pr) => {
    const chunk = chunks.find((candidate) => candidate.id === pr.chunk)
    return chunk === undefined ? [] : [{
      number: pr.number,
      branch: pr.head,
      chunk: chunk.id,
      title: chunk.title,
      summary: chunk.summary,
      files: chunk.files.map((file) => file.path)
    }]
  })

export const prTemplatePaths = [".github", "", "docs"].flatMap((dir) =>
  ["pull_request_template.md", "PULL_REQUEST_TEMPLATE.md"].map((name) => FilePath.make(dir === "" ? name : `${dir}/${name}`))
)

export const askBlocked = (session: SessionView | null) =>
  session === null || session.status._tag === "Ended" ? "No agent is connected" : null

export class PrActionFailed extends Schema.TaggedError<PrActionFailed>()("PrActionFailed", {
  action: Schema.Literals(["open", "push", "retarget", "status", "describe"]),
  reason: Schema.String
}, { httpApiStatus: 502 }) {}
