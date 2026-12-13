import { Cache, Clock, Context, Duration, Effect, Layer, Option, Ref, Result, Schedule, Semaphore, Stream, SubscriptionRef } from "effect"
import {
  BadSelection,
  ChangeMoved,
  type ChunkDiffQuery,
  ChunkNotFound,
  type CloseSession,
  CommentNotFound,
  CommentResolved,
  CommentSent,
  FixNotFound,
  MessageNotFound,
  type OpenSession,
  PlanRefused,
  PrNotFound,
  RangeNotInChunk,
  ReviewLocked,
  ShipBlocked,
  type ShipSettingsView,
  SessionEnded,
  type SessionStatus,
  type WaitForEvents,
  type WriteAgentReply,
  type WriteApproval,
  type WriteChat,
  type WriteChatAnswer,
  type WriteComment,
  type WriteDescription,
  type WriteReply,
  type WritePlan,
  type WriteSend,
  type WritePush,
  type WriteShip,
  type WriteToAgent,
  type WriteUnapproval,
  type WriteVisit
} from "../api/Api"
import {
  type AgentReply,
  type Anchor,
  chunksChangedBy,
  type Comment,
  type CommentView,
  fixedSince,
  fixOf,
  linesIn,
  linesInText,
  pathOnSide,
  type Placement,
  placeComment,
  placeOf,
  type Quote,
  type Reply,
  showsFile,
  type Side,
  unsentFrom
} from "../domain/comments"
import { quotedCommits } from "../domain/chat"
import { type ChunkFile, type Diff, type FileDiff, lineCounts, pathsOf } from "../domain/diff"
import {
  type ChunkId,
  type CommentId,
  type CommitSha,
  type ContentHash,
  EventId,
  type FilePath,
  type MessageId,
  type PrNumber,
  type ReplyId,
  PushId,
  SessionId,
  ShipId
} from "../domain/ids"
import {
  carriedOver,
  type Change,
  type ChangeAt,
  changedSinceApproval,
  commitsIn,
  type DiffSettings,
  sameChange
} from "../domain/review"
import { atPlanHead, checkPlan, clipToChunk, type PlanFact, traceBack } from "../domain/plan"
import { perFileStack, planStack, type Stack, stackHash } from "../domain/stack"
import {
  commentCounts,
  ended,
  eventComment,
  eventQuote,
  pending,
  type Presence,
  type Returned,
  type SessionEvent,
  type SessionFacts,
  sessionView,
  upTo
} from "../domain/session"
import {
  type BranchName,
  branchNames,
  commitMessage,
  type Fetched,
  isFinished,
  type Level,
  lastUnmerged,
  type NextStep,
  notClosed,
  PrActionFailed,
  prCheckDue,
  prCheckEvery,
  prsToDescribe,
  prTemplatePaths,
  prText,
  prTitle,
  type PrView,
  type Pushed,
  rebuildFrom,
  shipBlocked,
  type ShipSettings,
  shipPlan,
  type StackToolSetting,
  type Shipped,
  toolFor,
  trunkOf
} from "../domain/ship"
import { changeView, type ChangeView, type ChunkSummary, type FixedBy } from "../domain/view"
import { type BranchMove, Git, type GitError, type MergeConflict } from "../services/git/Git"
import { StackTool } from "../services/stack-tool/StackTool"
import { type Handing, Store } from "../services/store/Store"
import { type ChunkFilesKey, chunkFilesKey, diffCacheCapacity, type FixFilesKey, keepSuccesses } from "./diffCache"
import { buildLevel, type SliceDoesNotApply, sliceTree } from "./slices"

interface Position {
  readonly head: CommitSha
  readonly base: CommitSha
  readonly branch: string | null
  readonly untracked: ReadonlyArray<FilePath>
}

interface Seen {
  readonly position: Position
  readonly diff: Diff
  readonly plan: PlanFact | null
  readonly stack: Stack
  readonly content: ContentHash
}

interface State {
  readonly view: ChangeView
  readonly session: SessionFacts | null
  readonly current: Seen
  readonly previous: Seen | null
}

interface Listeners {
  readonly listening: number
  readonly returned: Returned | null
}

const nobody: Listeners = { listening: 0, returned: null }

const samePosition = (a: Position, b: Position) =>
  a.head === b.head && a.base === b.base && a.branch === b.branch && a.untracked.join("\0") === b.untracked.join("\0")

const versionOf = (position: Position, side: Side) => side === "new" ? position.head : position.base

export class ChangeState extends Context.Service<ChangeState, {
  readonly views: Stream.Stream<ChangeView>
  readonly chunkFiles: (
    hash: ContentHash,
    query: ChunkDiffQuery
  ) => Effect.Effect<ReadonlyArray<ChunkFile>, ChunkNotFound>
  readonly fixFiles: (reply: ReplyId) => Effect.Effect<ReadonlyArray<ChunkFile>, FixNotFound>
  readonly approve: (write: WriteApproval) => Effect.Effect<void, ChangeMoved | ReviewLocked>
  readonly unapprove: (write: WriteUnapproval) => Effect.Effect<void, ChangeMoved | ReviewLocked>
  readonly comment: (write: WriteComment) => Effect.Effect<void, ChangeMoved | RangeNotInChunk>
  readonly reply: (comment: CommentId, write: WriteReply) => Effect.Effect<void, ChangeMoved | CommentNotFound>
  readonly resolve: (comment: CommentId, change: ChangeAt) => Effect.Effect<void, ChangeMoved | CommentNotFound>
  readonly unresolve: (comment: CommentId, change: ChangeAt) => Effect.Effect<void, ChangeMoved | CommentNotFound>
  readonly deleteComment: (comment: CommentId, change: ChangeAt) => Effect.Effect<void, ChangeMoved | CommentNotFound | CommentSent>
  readonly send: (write: WriteSend) => Effect.Effect<void, ChangeMoved | ReviewLocked>
  readonly plan: (write: WritePlan) => Effect.Effect<void, ChangeMoved | PlanRefused>
  readonly setDiffSettings: (settings: DiffSettings) => Effect.Effect<void>
  readonly visit: (write: WriteVisit) => Effect.Effect<void, ChangeMoved>
  readonly sendToAgent: (
    comment: CommentId,
    write: WriteToAgent
  ) => Effect.Effect<void, ChangeMoved | CommentNotFound | SessionEnded>
  readonly chat: (write: WriteChat) => Effect.Effect<void, ChangeMoved | SessionEnded | RangeNotInChunk>
  readonly answerChat: (
    message: MessageId,
    write: WriteChatAnswer
  ) => Effect.Effect<void, ChangeMoved | SessionEnded | MessageNotFound>
  readonly openSession: (write: OpenSession) => Effect.Effect<{ session: SessionId; chunks: number }, ChangeMoved>
  readonly wait: (write: WaitForEvents) => Effect.Effect<ReadonlyArray<SessionEvent>, ChangeMoved | SessionEnded>
  readonly agentReply: (
    comment: CommentId,
    write: WriteAgentReply
  ) => Effect.Effect<void, ChangeMoved | SessionEnded | CommentNotFound | CommentResolved>
  readonly status: Effect.Effect<SessionStatus>
  readonly close: (write: CloseSession) => Effect.Effect<void, ChangeMoved>
  readonly openPr: (
    write: WriteShip
  ) => Effect.Effect<ReadonlyArray<{ number: PrNumber; url: string }>, ChangeMoved | BadSelection | ShipBlocked | PrActionFailed>
  readonly pushPr: (number: PrNumber, write: WritePush) => Effect.Effect<void, ChangeMoved | PrNotFound | PrActionFailed>
  readonly retargetPr: (number: PrNumber, write: WritePush) => Effect.Effect<void, ChangeMoved | PrNotFound | PrActionFailed>
  readonly describePr: (
    number: PrNumber,
    write: WriteDescription
  ) => Effect.Effect<void, ChangeMoved | PrNotFound | PrActionFailed>
  readonly refreshPrs: Effect.Effect<void>
  readonly shipSettings: Effect.Effect<ShipSettingsView>
  readonly setStackTool: (tool: StackToolSetting) => Effect.Effect<ShipSettingsView>
}>()("stackdiff/server/ChangeState") {
  static readonly layer = (options: { readonly baseRef: string }) =>
    Layer.effect(
      ChangeState,
      Effect.gen(function*() {
        const git = yield* Git
        const store = yield* Store
        const stackTool = yield* StackTool
        const { baseRef } = options
        const github = yield* Ref.make<ReadonlyMap<PrNumber, Fetched>>(new Map())
        const layerScope = yield* Effect.scope

        const readPosition = Effect.all({
          snapshot: git.snapshot,
          base: git.mergeBase(baseRef),
          branch: git.branch
        }).pipe(Effect.map(({ snapshot, base, branch }): Position => ({ head: snapshot.commit, base, branch, untracked: snapshot.untracked })))

        const changeAtPosition = (position: Position): Change => ({ branch: position.branch, base: baseRef })

        const traceToPlan = (position: Position, fact: PlanFact) => {
          if (fact.head === position.head && fact.base === position.base) return Effect.succeed(atPlanHead)
          const sinceHead = git.diff({ from: position.head, to: fact.head, whitespace: "show" })
          const sinceBase = fact.base === position.base
            ? Effect.succeed(null)
            : git.diff({ from: position.base, to: fact.base, whitespace: "show" })
          return Effect.all([sinceHead, sinceBase]).pipe(Effect.map(([head, base]) => traceBack(head, base)))
        }

        const chunked = Effect.fnUntraced(function*(position: Position, diff: Diff) {
          const fact = yield* store.plan(changeAtPosition(position))
          if (Option.isNone(fact)) return { plan: null, stack: perFileStack(diff) }
          const { plan } = fact.value
          return yield* traceToPlan(position, fact.value).pipe(
            Effect.map((trace) => ({ plan: fact.value, stack: planStack(plan, diff, trace) })),
            Effect.catch((error) =>
              Effect.logWarning("stackdiff could not trace the plan's head, showing one chunk per file", error).pipe(
                Effect.as({ plan: null, stack: perFileStack(diff) })
              )
            )
          )
        })

        const see = Effect.fnUntraced(function*(position: Position) {
          const diff = yield* git.diff({ from: position.base, to: position.head, whitespace: "show" })
          const { plan, stack } = yield* chunked(position, diff)
          return { position, diff, plan, stack, content: stackHash(stack.chunks) }
        })

        const changeOf = (seen: Seen): Change => changeAtPosition(seen.position)

        const placeComments = Effect.fnUntraced(function*(seen: Seen, comments: ReadonlyArray<Comment>) {
          const { position, stack } = seen
          const targetOf = (comment: Comment) => versionOf(position, comment.range.side)
          const moveKey = (comment: Comment) => `${comment.commit}..${targetOf(comment)}`
          const moving = comments.filter((comment) => comment.commit !== targetOf(comment))
          const ranges = new Map(moving.map((comment) => [moveKey(comment), { from: comment.commit, to: targetOf(comment) }]))
          const moves = new Map(
            (yield* Effect.forEach(ranges, ([key, range]) =>
              git.diff({ ...range, whitespace: "show" }).pipe(
                Effect.map((diff) => [[key, diff] as const]),
                Effect.catch((error) =>
                  Effect.logWarning("stackdiff could not follow comments to the new commit", error).pipe(Effect.as([]))
                )
              ))).flat()
          )
          return new Map(comments.flatMap((comment): ReadonlyArray<readonly [CommentId, Placement]> => {
            if (!moving.includes(comment)) return [[comment.id, placeComment(comment, undefined, stack.chunks)]]
            const diff = moves.get(moveKey(comment))
            return diff === undefined ? [] : [[comment.id, placeComment(comment, diff, stack.chunks)]]
          }))
        })

        const fixedBy = Effect.fnUntraced(function*(seen: Seen, fix: { readonly since: CommitSha; readonly commit: CommitSha }) {
          const { position, stack } = seen
          const changes = yield* git.diff({ from: fix.since, to: fix.commit, whitespace: "show" })
          const sinceFix = fix.commit === position.head
            ? null
            : yield* git.diff({ from: fix.commit, to: position.head, whitespace: "show" })
          return { chunks: chunksChangedBy(changes, sinceFix, stack.chunks), files: changes.files } satisfies FixedBy
        })

        const fixesIn = (seen: Seen, replies: ReadonlyArray<Reply>) =>
          Effect.forEach(replies, (reply) => {
            const fix = fixOf(reply)
            return fix === null ? Effect.succeed([]) : fixedBy(seen, fix).pipe(
              Effect.map((fixed) => [[reply.id, fixed] as const]),
              Effect.orElseSucceed(() => [])
            )
          }).pipe(Effect.map((fixes) => new Map(fixes.flat())))

        const lastPlaces = (view: ChangeView | null) =>
          (view?.comments ?? []).map((comment) => {
            const place = placeOf(comment.state)
            return [comment.id, { exact: place, near: place }] as const
          })

        const listeners = yield* Ref.make<ReadonlyMap<SessionId, Listeners>>(new Map())

        const presenceOf = Effect.fnUntraced(function*(session: SessionId) {
          const current = (yield* Ref.get(listeners)).get(session) ?? nobody
          return { listening: current.listening > 0, returned: current.returned } satisfies Presence
        })

        const updateListeners = (session: SessionId, update: (current: Listeners) => Listeners) =>
          Ref.update(listeners, (all) => new Map([...all, [session, update(all.get(session) ?? nobody)]])).pipe(
            Effect.andThen(showPresence(session))
          )

        const deriveView = Effect.fnUntraced(function*(seen: Seen, last: ChangeView | null) {
          const { position, stack } = seen
          const change = changeOf(seen)
          const read = yield* store.facts(change)
          const settings = yield* store.diffSettings
          const interdiffs = new Map(
            yield* Effect.forEach(changedSinceApproval(stack.chunks, read.approvals), ({ chunk, since }) =>
              git.diff({ from: since, to: position.head, whitespace: settings.whitespace, paths: pathsOf(chunk.files) }).pipe(
                Effect.map((diff) => [chunk.id, lineCounts(clipToChunk(stack, chunk, diff.files))] as const),
                Effect.orElseSucceed(() => [chunk.id, null] as const)
              ))
          )
          const carried = carriedOver({
            chunks: stack.chunks,
            approvals: read.approvals,
            interdiffs,
            whitespace: settings.whitespace,
            head: position.head
          })
          yield* Effect.forEach(carried, (approval) => store.approve(change, approval))
          const facts = carried.length === 0 ? read : yield* store.facts(change)
          const chat = yield* store.chatMessages(change)
          const plan = seen.plan === null ? [] : [seen.plan.head, seen.plan.base]
          yield* git.keep([...commitsIn(facts), ...quotedCommits(chat), ...plan]).pipe(
            Effect.catch((error) => Effect.logWarning("stackdiff could not keep the review's commits", error))
          )
          const placed = yield* placeComments(seen, facts.comments)
          const goneNow = facts.comments
            .filter((comment) => placed.get(comment.id)?.exact === null && !facts.outdated.includes(comment.id))
            .map((comment) => comment.id)
          yield* store.outdate(goneNow, position.head)
          const { session } = facts
          const view = changeView({
            branch: position.branch,
            base: { ref: baseRef, sha: position.base },
            head: position.head,
            untracked: position.untracked,
            stack,
            plan: seen.plan?.plan ?? null,
            facts: { ...facts, outdated: [...facts.outdated, ...goneNow] },
            chat,
            interdiffs,
            places: new Map([...lastPlaces(last), ...placed]),
            fixes: yield* fixesIn(seen, facts.replies),
            presence: session === null ? { listening: false, returned: null } : yield* presenceOf(session.id),
            github: yield* Ref.get(github),
            settings
          })
          return { view, session }
        })

        const first = yield* see(yield* readPosition)
        const state = yield* SubscriptionRef.make<State>({
          ...yield* deriveView(first, null),
          current: first,
          previous: null
        })
        const oneAtATime = yield* Semaphore.make(1)
        const oneOpenAtATime = yield* Semaphore.make(1)
        const onePrActionAtATime = yield* Semaphore.make(1)

        const showPresence = (session: SessionId) =>
          Effect.gen(function*() {
            const current = yield* SubscriptionRef.get(state)
            if (current.session?.id !== session) return
            const view = { ...current.view, session: sessionView(current.session, yield* presenceOf(session)) }
            yield* SubscriptionRef.set(state, { ...current, view })
          }).pipe(oneAtATime.withPermit)

        const refresh = SubscriptionRef.get(state).pipe(
          Effect.flatMap((current) =>
            Effect.flatMap(deriveView(current.current, current.view), (derived) => SubscriptionRef.set(state, { ...current, ...derived }))
          ),
          oneAtATime.withPermit
        )

        const moveTo = Effect.fnUntraced(function*(position: Position) {
          const current = yield* SubscriptionRef.get(state)
          const next = yield* see(position)
          yield* SubscriptionRef.set(state, { ...yield* deriveView(next, current.view), current: next, previous: current.current })
        })

        const followGit = Effect.gen(function*() {
          const position = yield* readPosition
          const current = yield* SubscriptionRef.get(state)
          if (!samePosition(position, current.current.position)) yield* moveTo(position)
        })

        const sync = followGit.pipe(
          oneAtATime.withPermit,
          Effect.catch((error) => Effect.logWarning("stackdiff sync failed, retrying", error))
        )

        yield* sync.pipe(Effect.repeat(Schedule.spaced("1 second")), Effect.forkScoped)

        const shown = (current: State) => [current.current, current.previous].filter((seen) => seen !== null)

        const findChunk = (current: State, hash: ContentHash, head: CommitSha) =>
          shown(current)
            .filter((seen) => seen.position.head === head)
            .flatMap((seen) => seen.stack.chunks.filter((chunk) => chunk.hash === hash).map((chunk) => ({ seen, chunk })))[0]

        const against = Effect.fnUntraced(function*(change: Change) {
          const current = yield* SubscriptionRef.get(state)
          const now = changeOf(current.current)
          if (!sameChange(change, now)) return yield* new ChangeMoved({ current: now })
          return current
        })

        const seenAt = Effect.fnUntraced(function*(change: ChangeAt) {
          const current = yield* against(change)
          const seen = shown(current).find((candidate) => candidate.position.head === change.head)
          if (seen === undefined) return yield* new ChangeMoved({ current: changeOf(current.current) })
          return { current, seen }
        })

        const quoteAt = Effect.fnUntraced(function*(change: ChangeAt, chunk: ChunkId, anchor: Anchor) {
          const { seen } = yield* seenAt(change)
          const found = seen.stack.chunks.find((candidate) => candidate.id === chunk)
          const commit = versionOf(seen.position, anchor.range.side)
          const hiddenLines = (files: ReadonlyArray<FileDiff>) =>
            showsFile(files, anchor)
              ? git.readFile(commit, anchor.path).pipe(Effect.orDie, Effect.map((text) => linesInText(text, anchor.range)))
              : Effect.succeed(null)
          const lines = found === undefined ? null : linesIn(found.files, anchor) ?? (yield* hiddenLines(found.files))
          if (lines === null) return yield* new RangeNotInChunk()
          return { ...anchor, commit, lines } satisfies Quote
        })

        const onComment = Effect.fnUntraced(function*(comment: CommentId, change: Change) {
          const current = yield* against(change)
          const found = current.view.comments.find((candidate) => candidate.id === comment)
          if (found === undefined) return yield* new CommentNotFound({ comment })
          return { current, comment: found }
        })

        const now = Clock.currentTimeMillis

        const openSessionIn = (current: State) =>
          current.session !== null && !ended(current.session) ? current.session : null

        const liveSession = Effect.fnUntraced(function*(current: State) {
          const session = openSessionIn(current)
          if (session === null) return yield* new SessionEnded()
          return session
        })

        const handing = (current: State, comment: CommentView, newReplies = 0): Handing => ({
          comment: comment.id,
          after: comment.replies.length + newReplies,
          head: current.current.position.head
        })

        const toAgent = (event: SessionEvent, handed: ReadonlyArray<Handing>) =>
          Effect.map(now, (createdAt) => ({ event, handed, createdAt }))

        const codeOf = (seen: Seen, comment: CommentView) => {
          const place = placeOf(comment.state)
          const chunk = seen.stack.chunks.find((candidate) => candidate.id === place?.chunk)
          return place === null || chunk === undefined ? null : linesIn(chunk.files, place)
        }

        const forAgent = (current: State, comment: CommentView) => eventComment(comment, codeOf(current.current, comment))

        const deliver = Effect.fnUntraced(function*(session: SessionFacts) {
          const { returned } = yield* presenceOf(session.id)
          if (returned === null) return
          yield* store.deliver(upTo(session, returned.last).map((event) => event.id))
          yield* updateListeners(session.id, (current) => ({ ...current, returned: null }))
          yield* refresh
        })

        const hand = Effect.fnUntraced(function*(session: SessionId, events: ReadonlyArray<SessionEvent>) {
          const last = events.at(-1)
          const at = yield* now
          if (last !== undefined) yield* updateListeners(session, (current) => ({ ...current, returned: { last: last.id, at } }))
          return events
        })

        const listen = (session: SessionId) =>
          SubscriptionRef.changes(state).pipe(
            Stream.map((current) => current.session),
            Stream.filter((facts): facts is SessionFacts =>
              facts !== null && facts.id === session && (pending(facts).length > 0 || ended(facts))
            ),
            Stream.runHead
          )

        const whileListening = <A, E>(session: SessionId, effect: Effect.Effect<A, E>) =>
          Effect.acquireUseRelease(
            updateListeners(session, (current) => ({ ...current, listening: current.listening + 1 })),
            () => effect,
            () => updateListeners(session, (current) => ({ ...current, listening: current.listening - 1 }))
          )

        const unlocked = (current: State) =>
          current.view.verdict._tag === "Locked"
            ? Effect.fail(new ReviewLocked({ reason: current.view.verdict.reason }))
            : Effect.void

        const prFailure = (action: PrActionFailed["action"]) =>
          Effect.mapError((error: PrActionFailed | GitError | MergeConflict | SliceDoesNotApply) => {
            switch (error._tag) {
              case "PrActionFailed":
                return error
              case "MergeConflict":
                return new PrActionFailed({
                  action,
                  reason: `Lines in ${error.paths.join(", ")} don't apply cleanly on the PR below or the base: nothing was pushed`
                })
              case "SliceDoesNotApply":
                return new PrActionFailed({ action, reason: `${error.path} doesn't apply to the base` })
              case "GitCommandFailed":
                return new PrActionFailed({ action, reason: error.stderr })
              case "NotAGitRepository":
                return new PrActionFailed({ action, reason: `not a git repository (${error.directory})` })
            }
          })

        const fetchStatuses = Effect.fnUntraced(function*(numbers: ReadonlyArray<PrNumber>) {
          if (numbers.length === 0) return false
          const before = yield* Ref.get(github)
          const fetched = yield* stackTool.status(numbers).pipe(
            Effect.match({
              onSuccess: (prs) => numbers.map((number) => [number, { pr: prs.find((pr) => pr.number === number) ?? null, unreachable: null }] as const),
              onFailure: (failure) =>
                numbers.map((number) => [number, { pr: before.get(number)?.pr ?? null, unreachable: failure.reason }] as const)
            })
          )
          const after = new Map([...before, ...fetched])
          yield* Ref.set(github, after)
          return JSON.stringify([...before]) !== JSON.stringify([...after])
        })

        const lastPrCheck = yield* Ref.make<number | null>(null)

        const refreshPrs = Effect.gen(function*() {
          yield* Ref.set(lastPrCheck, yield* now)
          const { view } = yield* SubscriptionRef.get(state)
          if (yield* fetchStatuses(view.prs.map((pr) => pr.number))) yield* refresh
        })

        const claimPrCheck = Effect.flatMap(now, (at) =>
          Ref.modify(lastPrCheck, (last) => prCheckDue(last, at) ? [true, at] : [false, last])
        )

        const refreshPrsIfDue = Effect.flatMap(claimPrCheck, (due) => due ? refreshPrs : Effect.void).pipe(
          Effect.catchCause((cause) => Effect.logWarning("stackdiff could not read PR status", cause))
        )

        const viewers = yield* Ref.make(0)

        const watched = Effect.acquireRelease(
          Ref.update(viewers, (count) => count + 1).pipe(Effect.andThen(Effect.forkIn(refreshPrsIfDue, layerScope))),
          () => Ref.update(viewers, (count) => count - 1)
        )

        yield* Effect.flatMap(Ref.get(viewers), (count) => count === 0 ? Effect.void : refreshPrsIfDue).pipe(
          Effect.repeat(Schedule.spaced(prCheckEvery)),
          Effect.forkScoped
        )

        const hashesOf = (stack: Stack, ids: ReadonlyArray<ChunkId>) =>
          stack.chunks.filter((chunk) => ids.includes(chunk.id)).map((chunk) => ({ chunk: chunk.id, hash: chunk.hash }))

        const atHead = Effect.fnUntraced(function*(change: ChangeAt) {
          const current = yield* against(change)
          if (change.head !== current.current.position.head) return yield* new ChangeMoved({ current: changeOf(current.current) })
          return { current, facts: yield* store.facts(changeOf(current.current)) }
        })

        const afterPrAction = refresh.pipe(Effect.andThen(refreshPrs))

        const holdsTheRest = (seen: Seen, chunks: ReadonlyArray<ChunkId>, commit: CommitSha) =>
          Effect.all([
            sliceTree({ stack: seen.stack, chunks, base: seen.position.base, head: seen.position.head }),
            git.treeOf(commit)
          ]).pipe(
            Effect.map(([expected, actual]) => expected === actual),
            Effect.provideService(Git, git),
            Effect.orElseSucceed(() => false)
          )

        const messageOf = (view: ChangeView, chunk: ChunkId) => {
          const summary = view.chunks.find((candidate) => candidate.id === chunk)
          return summary === undefined ? chunk : commitMessage(summary)
        }

        const buildLevels = Effect.fnUntraced(function*(current: State, levels: ReadonlyArray<Level>, parent: CommitSha) {
          const { position, stack } = current.current
          const built: Array<Level & { readonly commit: CommitSha; readonly on: CommitSha }> = []
          for (const level of levels) {
            const on = built.at(-1)?.commit ?? parent
            const commit = yield* buildLevel({
              stack,
              base: position.base,
              head: position.head,
              below: level.below,
              chunk: level.chunk,
              parent: on,
              message: messageOf(current.view, level.chunk)
            })
            built.push({ ...level, commit, on })
          }
          return built
        }, Effect.provideService(Git, git))

        const followLocally = Effect.fnUntraced(function*(seen: Seen, moves: ReadonlyArray<BranchMove>) {
          for (const move of moves) {
            const onHead = seen.position.branch === move.branch
            const lease = onHead ? yield* git.head.pipe(Effect.orDie) : move.lease
            const moved = yield* git.setBranch({ ...move, lease }).pipe(
              Effect.as(true),
              Effect.catch((error) =>
                Effect.logWarning(`stackdiff left the local ${move.branch} where it was`, error).pipe(Effect.as(false))
              )
            )
            if (moved && onHead) yield* git.moveHead(move.branch).pipe(Effect.orDie)
          }
          yield* sync
        })

        const updatePr = Effect.fnUntraced(function*(number: PrNumber, write: WritePush, step: NextStep["_tag"]) {
          const { current, facts } = yield* atHead(write.change)
          const pr = current.view.prs.find((candidate) => candidate.number === number)
          if (pr === undefined) return yield* new PrNotFound({ number })
          if (pr.next._tag !== step || facts.pushes.some((push) => push.id === write.id)) return
          const action = step === "Retarget" ? "retarget" : "push"
          const lastOf = (number: PrNumber) => {
            const shipped = facts.shipped.find((candidate) => candidate.number === number)!
            return { shipped, last: facts.pushes.findLast((push) => push.pr === shipped.id)! }
          }
          const newOnto = pr.next._tag === "Retarget" ? pr.next.onto : null
          const onto = newOnto ?? lastOf(number).last.onto
          const { on, levels } = rebuildFrom(current.view.prs, number, onto)
          const headBranch = current.current.position.branch
          if (on === null && newOnto === null && !levels.some((level) => level.branch === headBranch)) {
            return yield* new PrActionFailed({
              action,
              reason: `HEAD is not on the stack, so stackdiff can't tell which base #${number} goes on: check out ${levels.at(-1)?.branch}, then Push`
            })
          }
          const parent = on?.commit ?? (newOnto === null ? current.current.position.base : yield* git.fetch(onto).pipe(prFailure(action)))
          const built = yield* buildLevels(current, levels, parent).pipe(prFailure(action))
          const onHead = built.find((level) => level.branch === headBranch)
          if (onHead !== undefined && !(yield* holdsTheRest(current.current, [...onHead.below, onHead.chunk], onHead.commit))) {
            const from = on?.head ?? onto
            return yield* new PrActionFailed({
              action,
              reason: `${from} has changes your files don't: run git pull origin ${from}, then ${newOnto === null ? "Push" : "Restack"}`
            })
          }
          const moves = built.map(({ branch, commit, lease }) => ({ branch, commit, lease }))
          yield* stackTool.push(moves)
          yield* followLocally(current.current, moves)
          const retargeted = newOnto === null
            ? Result.succeed(undefined)
            : yield* Effect.result(stackTool.retarget({ number, branch: pr.head, onto: newOnto }))
          const reviewBase = (yield* SubscriptionRef.get(state)).current.position.base
          const at = yield* now
          yield* store.pushed(built.map((level): Pushed => {
            const { shipped, last } = lastOf(level.number)
            const pressed = level.number === number
            return {
              id: pressed ? write.id : PushId.make(`${write.id}-${level.number}`),
              pr: shipped.id,
              commit: level.commit,
              onto: pressed && Result.isSuccess(retargeted) ? onto : last.onto,
              on: pressed && on === null ? reviewBase : level.on,
              hashes: hashesOf(current.current.stack, [level.chunk])
            }
          }), at)
          yield* afterPrAction
          if (Result.isFailure(retargeted)) {
            return yield* new PrActionFailed({
              action,
              reason: `Pushed, but #${number} still points at ${lastOf(number).last.onto}: ${retargeted.failure.reason}`
            })
          }
        })

        const moveHeadOnto = Effect.fnUntraced(function*(prs: ReadonlyArray<PrView>) {
          const top = prs.at(-1)
          yield* followGit.pipe(oneAtATime.withPermit, Effect.orDie)
          const { current } = yield* SubscriptionRef.get(state)
          if (top === undefined || current.position.branch === top.head || current.position.branch === null) return
          if (!(yield* holdsTheRest(current, prs.map((pr) => pr.chunk), top.commit))) {
            return yield* new PrActionFailed({
              action: "open",
              reason: `The PRs are open, but HEAD stays on ${current.position.branch}: your files are not #${top.number} plus the chunks left`
            })
          }
          yield* store.follow(changeOf(current), { branch: top.head, base: baseRef })
          yield* git.moveHead(top.head).pipe(prFailure("open"))
          yield* sync
        })

        const nextLevels = Effect.fnUntraced(function*(view: ChangeView, settings: ShipSettings) {
          const blocked = shipBlocked(view)
          if (blocked !== null || view.branch === null) return yield* new ShipBlocked({ reason: blocked ?? "" })
          const input = { branch: view.branch, baseRef, prs: view.prs }
          const { shipping, bottom } = shipPlan({ ...input, chunks: view.chunks })
          const names = branchNames(settings.branchTemplate, { ...input, chunks: shipping })
          if (Result.isFailure(names)) return yield* new ShipBlocked({ reason: names.failure })
          return {
            onto: bottom.branch,
            levels: shipping.map((chunk, index) => ({
              chunk,
              branch: names.success[index]!,
              title: prTitle(settings.titleTemplate, chunk)
            }))
          }
        })

        const shipLevel = Effect.fnUntraced(function*(
          current: State,
          level: { readonly chunk: ChunkSummary; readonly branch: BranchName; readonly title: string },
          onto: string,
          id: ShipId
        ) {
          const { view } = current
          const { position, stack } = current.current
          const inStack = notClosed(view.prs)
          const { body } = prText(level.chunk)
          const parent = lastUnmerged(inStack)?.commit ?? (inStack.length === 0 ? position.base : yield* git.fetch(onto).pipe(prFailure("open")))
          const commit = yield* buildLevel({
            stack,
            base: position.base,
            head: position.head,
            below: inStack.map((pr) => pr.chunk),
            chunk: level.chunk.id,
            parent,
            message: commitMessage(level.chunk)
          }).pipe(Effect.provideService(Git, git), prFailure("open"))
          yield* git.setBranch({ branch: level.branch, commit, lease: null }).pipe(prFailure("open"))
          const opened = yield* stackTool.open({
            branch: level.branch,
            commit,
            onto,
            trunk: trunkOf(baseRef),
            title: level.title,
            body,
            below: view.prs.filter((pr) => !isFinished(pr)).map((pr) => pr.number)
          })
          yield* store.ship(changeOf(current.current), {
            id,
            number: opened.number,
            url: opened.url,
            head: level.branch,
            chunk: level.chunk.id
          }, {
            id: PushId.make(id),
            pr: id,
            commit,
            onto,
            on: parent,
            hashes: hashesOf(stack, [level.chunk.id])
          }, yield* now)
        })

        const prTemplate = Effect.fnUntraced(function*(head: CommitSha) {
          for (const path of prTemplatePaths) {
            const text = yield* git.readFile(head, path).pipe(Effect.orElseSucceed(() => ""))
            if (text.trim() !== "") return text
          }
          return null
        })

        const askToDescribe = Effect.fnUntraced(function*(id: EventId, prs: ReadonlyArray<PrView>) {
          const current = yield* SubscriptionRef.get(state)
          const session = openSessionIn(current)
          const asking = prsToDescribe(prs, current.view.chunks)
          if (session === null || asking.length === 0) return
          const { instructions } = yield* store.shipSettings(changeOf(current.current))
          yield* store.tell(
            yield* toAgent({
              type: "describe_prs",
              id,
              session: session.id,
              instructions,
              template: yield* prTemplate(current.current.position.head),
              prs: asking
            }, [])
          )
          yield* refresh
        })

        const shipSettingsView = Effect.map(
          Effect.all({
            settings: Effect.flatMap(SubscriptionRef.get(state), (current) => store.shipSettings(changeOf(current.current))),
            choices: stackTool.choices
          }),
          ({ settings, choices }) => ({ settings, ...choices })
        )

        const textAt = (commit: CommitSha, file: FileDiff, side: Side) => {
          const path = pathOnSide(file, side)
          return path === null || file.hunks.length === 0 ? Effect.succeed("") : git.readFile(commit, path).pipe(Effect.orDie)
        }

        const withTexts = (from: CommitSha, to: CommitSha, files: ReadonlyArray<FileDiff>) =>
          Effect.forEach(files, (file) =>
            Effect.all({ oldText: textAt(from, file, "old"), newText: textAt(to, file, "new") }, { concurrency: 2 }).pipe(
              Effect.map((texts): ChunkFile => ({ file, ...texts }))
            ), { concurrency: 8 })

        const readChunkFiles = Effect.fnUntraced(function*(key: ChunkFilesKey) {
          const found = findChunk(yield* SubscriptionRef.get(state), key.hash, key.head)
          if (found === undefined || found.seen.position.base !== key.base) {
            return yield* new ChunkNotFound({ hash: key.hash, head: key.head })
          }
          const { seen, chunk } = found
          const from = key.since ?? seen.position.base
          const to = seen.position.head
          const rediffed = git.diff({ from, to, whitespace: key.whitespace, paths: pathsOf(chunk.files) }).pipe(
            Effect.orDie,
            Effect.map((diff) => clipToChunk(seen.stack, chunk, diff.files))
          )
          const files = key.whitespace === "show" && key.since === null ? chunk.files : yield* rediffed
          return yield* withTexts(from, to, files)
        })

        const readFixFiles = Effect.fnUntraced(function*({ since, commit }: FixFilesKey) {
          const diff = yield* git.diff({ from: since, to: commit, whitespace: "show" }).pipe(Effect.orDie)
          return yield* withTexts(since, commit, diff.files)
        })

        const cachedChunkFiles = yield* Cache.makeWith(readChunkFiles, { capacity: diffCacheCapacity, timeToLive: keepSuccesses })
        const cachedFixFiles = yield* Cache.makeWith(readFixFiles, { capacity: diffCacheCapacity, timeToLive: keepSuccesses })

        return ChangeState.of({
          views: Stream.unwrap(watched.pipe(Effect.as(SubscriptionRef.changes(state).pipe(Stream.map((current) => current.view))))),
          chunkFiles: Effect.fn("ChangeState.chunkFiles")(function*(hash, query) {
            const found = findChunk(yield* SubscriptionRef.get(state), hash, query.head)
            if (found === undefined) return yield* new ChunkNotFound({ hash, head: query.head })
            return yield* Cache.get(cachedChunkFiles, chunkFilesKey(hash, found.seen.position.base, query))
          }),
          fixFiles: Effect.fn("ChangeState.fixFiles")(function*(reply) {
            const { view } = yield* SubscriptionRef.get(state)
            const found = view.comments.flatMap((comment) => comment.replies).find((candidate) => candidate.id === reply)
            const fix = found === undefined ? null : fixOf(found)
            if (fix === null) return yield* new FixNotFound({ reply })
            return yield* Cache.get(cachedFixFiles, { since: fix.since, commit: fix.commit })
          }),
          approve: Effect.fn("ChangeState.approve")(function*({ change, chunk, hash }) {
            const current = yield* against(change)
            yield* unlocked(current)
            yield* store.approve(change, { chunk, hash, head: change.head })
            yield* refresh
          }),
          unapprove: Effect.fn("ChangeState.unapprove")(function*({ change, chunk }) {
            yield* unlocked(yield* against(change))
            yield* store.unapprove(change, chunk)
            yield* refresh
          }),
          comment: Effect.fn("ChangeState.comment")(function*(write) {
            const quote = yield* quoteAt(write.change, write.chunk, { path: write.path, range: write.range })
            yield* store.comment(write.change, { id: write.id, chunk: write.chunk, ...quote, body: write.body, createdAt: yield* now })
            yield* refresh
          }),
          reply: Effect.fn("ChangeState.reply")(function*(comment, write) {
            const { current, comment: thread } = yield* onComment(comment, write.change)
            const session = openSessionIn(current)
            const answer = session !== null && thread.state._tag === "Asked"
              ? yield* toAgent(
                { type: "answer", id: EventId.make(write.id), session: session.id, comment, body: write.body },
                [handing(current, thread, 1)]
              )
              : null
            yield* store.reply({ id: write.id, comment, author: { _tag: "You" }, body: write.body, createdAt: yield* now }, answer)
            yield* refresh
          }),
          resolve: (comment, change) =>
            onComment(comment, change).pipe(Effect.andThen(store.resolve(comment)), Effect.andThen(refresh)),
          unresolve: (comment, change) =>
            onComment(comment, change).pipe(Effect.andThen(store.unresolve(comment)), Effect.andThen(refresh)),
          deleteComment: Effect.fn("ChangeState.deleteComment")(function*(comment, change) {
            const found = yield* onComment(comment, change)
            if (!found.comment.deletable) return yield* new CommentSent({ comment })
            yield* store.deleteComment(comment)
            yield* refresh
          }),
          send: Effect.fn("ChangeState.send")(function*(write) {
            const { current, seen } = yield* seenAt(write.change)
            yield* unlocked(current)
            const unsent = unsentFrom(current.view.comments, write.chunk)
            const session = openSessionIn(current)
            const telling = session === null || unsent.length === 0 ? null : yield* toAgent({
              type: "review_comments",
              id: EventId.make(write.id),
              session: session.id,
              summary: write.summary,
              comments: unsent.map((comment) => forAgent(current, comment))
            }, unsent.map((comment) => handing(current, comment)))
            yield* store.send(write.change, {
              id: write.id,
              head: write.change.head,
              content: seen.content,
              summary: write.summary
            }, unsent.map((comment) => handing(current, comment)), telling)
            yield* refresh
          }),
          plan: Effect.fn("ChangeState.plan")(function*(write) {
            yield* followGit.pipe(Effect.orDie)
            const { current } = yield* against(write.change)
            const { head, base } = current.position
            const problems = checkPlan(write.plan, current.diff)
            if (problems.length > 0) return yield* new PlanRefused({ problems })
            yield* store.savePlan(write.change, { id: write.id, head, base, plan: write.plan })
            yield* moveTo(current.position).pipe(Effect.orDie)
          }, oneAtATime.withPermit),
          setDiffSettings: (settings) => store.setDiffSettings(settings).pipe(Effect.andThen(refresh)),
          visit: ({ change, page }) =>
            against(change).pipe(Effect.andThen(store.visit(change, page)), Effect.andThen(refresh)),
          sendToAgent: Effect.fn("ChangeState.sendToAgent")(function*(comment, write) {
            const found = yield* onComment(comment, write.change)
            const session = yield* liveSession(found.current)
            if (!found.comment.unsent) return
            yield* store.tell(
              yield* toAgent(
                { type: "comment", id: write.id, session: session.id, comment: forAgent(found.current, found.comment) },
                [handing(found.current, found.comment)]
              )
            )
            yield* refresh
          }),
          chat: Effect.fn("ChangeState.chat")(function*(write) {
            const session = yield* liveSession(yield* against(write.change))
            const { id, on, about, body } = write
            const quote = about === null
              ? null
              : on._tag === "Chunk"
              ? yield* quoteAt(write.change, on.id, about)
              : yield* new RangeNotInChunk()
            yield* store.chat(
              write.change,
              { _tag: "Asked", id, on, quote, body, createdAt: yield* now },
              yield* toAgent({
                type: "chat",
                id: EventId.make(id),
                session: session.id,
                message: id,
                chunk: on._tag === "Chunk" ? on.id : null,
                quote: quote === null ? null : eventQuote(quote),
                body
              }, [])
            )
            yield* refresh
          }),
          answerChat: Effect.fn("ChangeState.answerChat")(function*(message, write) {
            const current = yield* against(write.change)
            const session = yield* liveSession(current)
            const asked = current.view.chat.some((entry) => entry.id === message && entry.author._tag === "You")
            if (!asked) return yield* new MessageNotFound({ message })
            yield* store.chat(write.change, {
              _tag: "Answered",
              id: write.id,
              question: message,
              agent: session.agent,
              body: write.body,
              createdAt: yield* now
            }, null)
            yield* refresh
          }),
          openSession: Effect.fn("ChangeState.openSession")(function*(write) {
            const current = yield* against(write.change)
            const open = openSessionIn(current)
            const chunks = current.view.chunks.length
            if (open !== null) return { session: open.id, chunks }
            const session = SessionId.make(`s_${crypto.randomUUID().slice(0, 8)}`)
            yield* store.openSession(write.change, { id: session, agent: write.agent, createdAt: yield* now })
            yield* refresh
            return { session, chunks }
          }, oneOpenAtATime.withPermit),
          wait: Effect.fn("ChangeState.wait")(function*(write) {
            const before = yield* against(write.change)
            if (before.session === null) return yield* new SessionEnded()
            const asked = before.session
            return yield* whileListening(asked.id, Effect.gen(function*() {
              yield* deliver(asked)
              const session = (yield* SubscriptionRef.get(state)).session
              if (session === null || ended(session)) return yield* new SessionEnded()
              const ready = pending(session)
              if (ready.length > 0) return yield* hand(session.id, ready)
              const heard = yield* listen(session.id).pipe(Effect.timeoutOption(Duration.millis(write.timeout)))
              const facts = Option.flatten(heard)
              if (Option.isNone(facts)) return []
              if (ended(facts.value)) return yield* new SessionEnded()
              return yield* hand(session.id, pending(facts.value))
            }))
          }),
          agentReply: Effect.fn("ChangeState.agentReply")(function*(comment, write) {
            yield* sync
            const { current, comment: thread } = yield* onComment(comment, write.change)
            const session = yield* liveSession(current)
            if (thread.state._tag === "Resolved") return yield* new CommentResolved({ comment })
            const facts = yield* store.facts(write.change)
            const reply: AgentReply = write.kind === "fix"
              ? { _tag: "Fix", since: fixedSince(thread, facts.handed, facts.replies), commit: current.current.position.head }
              : write.kind === "question"
              ? { _tag: "Question" }
              : { _tag: "Note" }
            yield* store.reply({
              id: write.id,
              comment,
              author: { _tag: "Agent", name: session.agent, reply },
              body: write.body,
              createdAt: yield* now
            }, null)
            yield* refresh
          }),
          openPr: Effect.fn("ChangeState.openPr")(function*(write) {
            const idOf = (chunk: ChunkId) => ShipId.make(`${write.id}-${chunk}`)
            const opened = (shipped: ReadonlyArray<Shipped>) =>
              write.chunks.flatMap((chunk) =>
                shipped.filter((pr) => pr.id === idOf(chunk)).map((pr) => ({ number: pr.number, url: pr.url }))
              )
            const before = yield* atHead(write.change)
            yield* store.setShipSettings(write.change, write.settings)
            const left = write.chunks.filter((chunk) => !before.facts.shipped.some((shipped) => shipped.id === idOf(chunk)))
            if (left.length > 0) {
              const { readiness } = toolFor(write.settings.tool, yield* stackTool.choices)
              if (readiness._tag === "Blocked") return yield* new ShipBlocked({ reason: readiness.reason })
              const { levels } = yield* nextLevels(before.current.view, write.settings)
              if (left.some((chunk, index) => levels[index]?.chunk.id !== chunk)) return yield* new BadSelection()
              for (const chunk of left) {
                const { current } = yield* atHead(write.change)
                const next = yield* nextLevels(current.view, write.settings)
                const [level] = next.levels
                if (level?.chunk.id !== chunk) return yield* new BadSelection()
                yield* shipLevel(current, level, next.onto, idOf(chunk))
                yield* refresh
              }
              yield* afterPrAction
            }
            const shipped = (yield* SubscriptionRef.get(state)).view.prs.filter((pr) => write.chunks.includes(pr.chunk))
            yield* askToDescribe(EventId.make(`${write.id}-describe`), shipped)
            yield* moveHeadOnto(notClosed((yield* SubscriptionRef.get(state)).view.prs))
            return opened((yield* store.facts(write.change)).shipped)
          }, onePrActionAtATime.withPermit),
          pushPr: (number, write) => updatePr(number, write, "Push").pipe(onePrActionAtATime.withPermit),
          retargetPr: (number, write) => updatePr(number, write, "Retarget").pipe(onePrActionAtATime.withPermit),
          describePr: Effect.fn("ChangeState.describePr")(function*(number, write) {
            yield* against(write.change)
            const shipped = (yield* store.facts(write.change)).shipped.findLast((pr) => pr.number === number)
            if (shipped === undefined) return yield* new PrNotFound({ number })
            yield* stackTool.describe(number, write.body)
            yield* store.describe(shipped.id, yield* now)
            yield* refresh
          }),
          refreshPrs,
          shipSettings: shipSettingsView,
          setStackTool: (tool) => store.setStackTool(tool).pipe(Effect.andThen(shipSettingsView)),
          status: Effect.map(SubscriptionRef.get(state), ({ view }) => ({
            session: view.session,
            head: view.head,
            comments: commentCounts(view.comments)
          })),
          close: Effect.fn("ChangeState.close")(function*(write) {
            const session = openSessionIn(yield* against(write.change))
            if (session === null) return
            yield* store.tell(yield* toAgent({ type: "closed", id: write.id, session: session.id }, []))
            yield* refresh
          })
        })
      })
    )
}
