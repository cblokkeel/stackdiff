import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { ChunkId, CommentId, CommitSha, EventId, ReplyId } from "../../../src/domain/ids"
import { AppRoute } from "../../routes"
import {
  CommentThreadMessage,
  CommentThreadNoDeps,
  DeleteComment,
  NewReplyId,
  NewToAgentId,
  ReplyToComment,
  SendToAgent,
  SetResolution
} from "./CommentThread"
import { JumpTo, JumpToMessage } from "./JumpTo"
import { ShowCard } from "./ShowCard"
import { commentAt, openAt } from "./testComments"

const change = { branch: "feature", base: "main", head: CommitSha.make("a1c9e2f") }
const open = openAt("c1", 53, 55)
const placeOfOpen = { chunk: open.chunk, path: open.path, range: open.range }
const box = HtmlLocator.role("textbox", { name: "Reply" })
const replyId = ReplyId.make("r-draft")

const replying = Effect.map(HtmlScene.make(CommentThreadNoDeps, { comment: open, change, agent: null }), (s) =>
  s.click(HtmlLocator.role("button", { name: "Reply" }))
    .expectExact(NewReplyId.make())
    .resolve(NewReplyId, CommentThreadMessage.MadeReplyId({ id: replyId })))

describe("CommentThread (S-25)", () => {
  it.effect("shows the comment, its replies and its state, with Reply and Resolve", () =>
    Effect.gen(function*() {
      const replied = {
        ...open,
        replies: [{ id: ReplyId.make("r1"), comment: open.id, author: { _tag: "You" as const }, body: "Or rebase instead?", createdAt: 0 }]
      }
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: replied, change, agent: null })
      s.expect(Locator.className("cc-range")).toHaveText("L53–55")
        .expect(Locator.className("cc-body")).toHaveText("VersionConflict should carry frameId")
        .expect(Locator.className("tr-body")).toHaveText("Or rebase instead?")
        .expect(Locator.className("tf-badge")).toHaveText("Open")
        .expect(HtmlLocator.role("button", { name: "Resolve" })).toExist()
    }))

  it.effect("replies with the trimmed text, then closes the reply box", () =>
    Effect.gen(function*() {
      const s = yield* replying
      s.type(box, " Fine as is \n")
        .keydown(box, "Enter", { meta: true })
        .expectExact(ReplyToComment.make({ comment: open.id, change, id: replyId, body: "Fine as is" }))
        .resolve(ReplyToComment, CommentThreadMessage.SucceededReply())
        .expect(box).toHaveCount(0)
    }))

  it.effect("retries a reply with the same id after Couldn't save", () =>
    Effect.gen(function*() {
      const s = yield* replying
      s.type(box, "Fine as is")
        .submit(box)
        .resolve(ReplyToComment, CommentThreadMessage.FailedWrite({ failure: "Unsaved" }))
        .submit(box)
        .expectExact(ReplyToComment.make({ comment: open.id, change, id: replyId, body: "Fine as is" }))
        .resolve(ReplyToComment, CommentThreadMessage.SucceededReply())
    }))

  it.effect("resolves an open comment (R15: only you resolve)", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: open, change, agent: null })
      s.click(HtmlLocator.role("button", { name: "Resolve" }))
        .expectExact(SetResolution.make({ comment: open.id, change, resolution: "resolve" }))
        .resolve(SetResolution, CommentThreadMessage.SucceededResolution())
    }))

  it.effect("folds an outdated comment under its top row, and the same row opens and folds it again", () =>
    Effect.gen(function*() {
      const toggle = HtmlLocator.role("button", { name: /Outdated.*L2–3.*VersionConflict should carry frameId/ })
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: commentAt("c2", { _tag: "Outdated" }), change, agent: null })
      s.expect(toggle).toHaveAttribute("aria-expanded", "false")
        .expect(toggle).toHaveAttribute("title", "Show this comment")
        .expect(Locator.className("cc")).toHaveCount(0)
        .click(toggle)
        .expect(toggle).toHaveAttribute("aria-expanded", "true")
        .expect(toggle).toHaveAttribute("title", "Hide this comment")
        .expect(Locator.className("thread-written-lines"))
        .toHaveText("if (stale) { throw new VersionConflict()")
        .expect(Locator.className("tf-badge")).toHaveText("Outdated")
        .expect(HtmlLocator.role("button", { name: "Hide" })).toHaveCount(0)
        .click(toggle)
        .expect(toggle).toHaveAttribute("aria-expanded", "false")
        .expect(Locator.className("cc")).toHaveCount(0)
    }))

  it.effect("has no fold row on an open comment", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: open, change, agent: null })
      s.expect(Locator.className("thread-toggle")).toHaveCount(0)
        .expect(Locator.className("cc")).toHaveCount(1)
    }))

  it.effect("unresolves a resolved comment", () =>
    Effect.gen(function*() {
      const resolved = commentAt("c3", { _tag: "Resolved", place: null })
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: resolved, change, agent: null })
      s.click(HtmlLocator.role("button", { name: /Resolved/ }))
        .click(HtmlLocator.role("button", { name: "Unresolve" }))
        .expectExact(SetResolution.make({ comment: resolved.id, change, resolution: "unresolve" }))
        .resolve(SetResolution, CommentThreadMessage.SucceededResolution())
    }))

  it.effect("shows Delete in place of Resolve on a comment you can still delete, deletes at once, and is off while it runs", () =>
    Effect.gen(function*() {
      const unsent = { ...open, unsent: true, deletable: true }
      const deleteButton = HtmlLocator.role("button", { name: "Delete" })
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: unsent, change, agent: null })
      s.expect(HtmlLocator.role("button", { name: "Resolve" })).toHaveCount(0)
        .click(deleteButton)
        .expectExact(DeleteComment.make({ comment: open.id, change }))
        .keepPending(DeleteComment.make({ comment: open.id, change }))
        .expect(deleteButton).toHaveAttribute("aria-busy", "true")
        .click(deleteButton)
        .expectIgnored()
        .resolve(DeleteComment, CommentThreadMessage.SucceededDelete())
    }))

  it.effect("keeps Resolve on a comment that went to the agent, and says why when it went meanwhile", () =>
    Effect.gen(function*() {
      const sent = yield* HtmlScene.make(CommentThreadNoDeps, { comment: open, change, agent: null })
      sent.expect(HtmlLocator.role("button", { name: "Delete" })).toHaveCount(0)
        .expect(HtmlLocator.role("button", { name: "Resolve" })).toExist()
      const racing = yield* HtmlScene.make(CommentThreadNoDeps, { comment: { ...open, deletable: true }, change, agent: null })
      racing.click(HtmlLocator.role("button", { name: "Delete" }))
        .resolve(DeleteComment, CommentThreadMessage.FailedWrite({ failure: "CommentSent" }))
        .expect(HtmlLocator.role("alert")).toHaveText("It went to the agent, so you can't delete it now. Resolve it instead.")
        .expect(Locator.attr("aria-busy")).toHaveCount(0)
    }))

  it.effect("keeps Unresolve on a resolved comment you could still delete", () =>
    Effect.gen(function*() {
      const resolved = { ...commentAt("c5", { _tag: "Resolved", place: placeOfOpen }), deletable: true }
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: resolved, change, agent: null })
      s.click(HtmlLocator.role("button", { name: /Resolved/ }))
        .expect(HtmlLocator.role("button", { name: "Unresolve" })).toExist()
        .expect(HtmlLocator.role("button", { name: "Delete" })).toHaveCount(0)
    }))

  it.effect("opens and shows its card when a thread row jumps to it, and stays open after", () =>
    Effect.gen(function*() {
      const resolved = commentAt("c6", { _tag: "Resolved", place: null })
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: resolved, change, agent: null })
      s.expect(Locator.className("cc")).toHaveCount(0)
        .shared(JumpTo, { count: 1, place: null, thread: resolved.id })
        .expectMount(ShowCard({ jump: 1 }))
        .mounted(ShowCard, undefined)
        .sent(JumpTo, JumpToMessage.ReachedThread({ thread: resolved.id }))
        .shared(JumpTo, { count: 1, place: null, thread: null })
        .expect(Locator.className("cc-body")).toHaveText("VersionConflict should carry frameId")
        .expect(Locator.className("thread-toggle")).toHaveAttribute("aria-expanded", "true")
    }))

  it.effect("stays folded when a row jumps to another thread", () =>
    Effect.gen(function*() {
      const resolved = commentAt("c7", { _tag: "Resolved", place: null })
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: resolved, change, agent: null })
      s.shared(JumpTo, { count: 1, place: null, thread: CommentId.make("other") })
        .expect(Locator.className("cc")).toHaveCount(0)
    }))

  it.effect("labels a comment with the lines it sits on now, after a commit moved them", () =>
    Effect.gen(function*() {
      const moved = { ...open, state: { ...open.state, place: { ...placeOfOpen, range: { side: "new", start: 55, end: 57 } } } } as const
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: moved, change, agent: null })
      s.expect(Locator.className("cc-range")).toHaveText("L55–57")
    }))
})

describe("CommentThread in an agent session (S-38–S-40)", () => {
  const agent = "Claude Code"
  const fix = CommitSha.make("b7d1e00aaaa")
  const agentReply = (reply: "Fix" | "Question") => ({
    id: ReplyId.make("r-agent"),
    comment: open.id,
    author: {
      _tag: "Agent" as const,
      name: agent,
      reply: reply === "Fix" ? { _tag: "Fix" as const, since: fix, commit: fix } : { _tag: "Question" as const }
    },
    body: "Added frameId as the first argument",
    createdAt: 0
  })

  it.effect("sends one open comment to the agent now, and retries with the same id", () =>
    Effect.gen(function*() {
      const id = EventId.make("e-now")
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: { ...open, unsent: true }, change, agent })
      s.expect(Locator.className("tf-hint")).toHaveText("Goes to Claude Code with your next send, or send it now.")
        .click(HtmlLocator.role("button", { name: "Send to agent" }))
        .expectExact(NewToAgentId.make())
        .resolve(NewToAgentId, CommentThreadMessage.MadeToAgentId({ id }))
        .expectExact(SendToAgent.make({ comment: open.id, change, id }))
        .resolve(SendToAgent, CommentThreadMessage.FailedWrite({ failure: "Unsaved" }))
        .click(HtmlLocator.role("button", { name: "Send to agent" }))
        .expectExact(SendToAgent.make({ comment: open.id, change, id }))
        .resolve(SendToAgent, CommentThreadMessage.SucceededSendToAgent())
    }))

  it.effect("offers no Send to agent without a session, once the comment is sent, or after the agent's answer", () =>
    Effect.gen(function*() {
      const sent = { ...open, state: { _tag: "Sent" as const, place: placeOfOpen } }
      const alone = yield* HtmlScene.make(CommentThreadNoDeps, { comment: { ...open, unsent: true }, change, agent: null })
      alone.expect(HtmlLocator.role("button", { name: "Send to agent" })).toHaveCount(0)
      const handed = yield* HtmlScene.make(CommentThreadNoDeps, { comment: sent, change, agent })
      handed.expect(HtmlLocator.role("button", { name: "Send to agent" })).toHaveCount(0)
        .expect(Locator.className("tf-badge")).toHaveText("Sent to agent")
      const answered = yield* HtmlScene.make(CommentThreadNoDeps, { comment: open, change, agent })
      answered.expect(HtmlLocator.role("button", { name: "Send to agent" })).toHaveCount(0)
        .expect(Locator.className("tf-hint")).toHaveText("Claude Code replied. Resolve it, or reply to send it back.")
    }))

  it.effect("shows the agent's fix under the comment with its commit, Addressed, with Reply and Resolve (stNQwzWqEa)", () =>
    Effect.gen(function*() {
      const addressed = {
        ...open,
        replies: [agentReply("Fix")],
        state: { _tag: "Addressed" as const, place: placeOfOpen, commit: fix }
      }
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: addressed, change, agent })
      s.expect(Locator.className("tr-author")).toHaveText("Claude Code")
        .expect(Locator.className("tr-av")).toHaveText("CC")
        .expect(Locator.className("tr-tag")).toHaveText("agent")
        .expect(Locator.className("tr-commit-l")).toHaveText("Addressed in")
        .expect(Locator.className("tr-commit")).toHaveText(/b7d1e00$/)
        .expect(Locator.className("tf-badge")).toHaveText("Addressed")
        .expect(HtmlLocator.role("button", { name: "Reply" })).toExist()
        .expect(HtmlLocator.role("button", { name: "Resolve" })).toExist()
    }))

  it.effect("links the chunk the fix changed when it is not the comment's own (§10)", () =>
    Effect.gen(function*() {
      const elsewhere = ChunkId.make("file:src/frames/errors.ts")
      const addressed = {
        ...open,
        replies: [agentReply("Fix")],
        state: { _tag: "Addressed" as const, place: placeOfOpen, commit: fix },
        fixedIn: [{ commit: fix, chunk: elsewhere, num: 4 }]
      }
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: addressed, change, agent })
      s.expect(Locator.className("tr-commit")).toHaveText("Addressed in04·b7d1e00")
        .expect(HtmlLocator.role("link", { name: "04" })).toHaveAttribute("href", AppRoute.Chunk.href({ params: { id: elsewhere } }))
    }))

  it.effect("reads Agent asked when the agent asked, and says your reply goes at once", () =>
    Effect.gen(function*() {
      const asked = { ...open, replies: [agentReply("Question")], state: { _tag: "Asked" as const, place: placeOfOpen } }
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: asked, change, agent })
      s.expect(Locator.className("tf-badge")).toHaveText("Agent asked")
        .expect(Locator.className("tf-hint")).toHaveText("Claude Code asked. Your reply goes to it at once.")
        .expect(Locator.className("tr-commit")).toHaveCount(0)
    }))
})

describe("CommentThread: Show fix", () => {
  const reply = ReplyId.make("r-fix")
  const fixCommit = CommitSha.make("b7d1e00aaaa")
  const fixReply = {
    id: reply,
    comment: open.id,
    author: { _tag: "Agent" as const, name: "Claude Code", reply: { _tag: "Fix" as const, since: CommitSha.make("sent"), commit: fixCommit } },
    body: "Kept the enum and added PowerUs",
    createdAt: 0
  }
  const fixed = (size: { adds: number; dels: number; files: number; elsewhere: number }) => ({
    ...open,
    replies: [fixReply],
    state: { _tag: "Addressed" as const, place: placeOfOpen, commit: fixCommit },
    fixes: [{ reply, ...size }]
  })
  const showing = (size: Parameters<typeof fixed>[0]) =>
    HtmlScene.make(CommentThreadNoDeps, { comment: fixed(size), change, agent: null })
  const preview = Locator.className("thread-fix-diff")
  const wholeHref = AppRoute.Chunk.href({ params: { id: open.chunk }, search: { fix: reply } })

  it.effect("opens the fix's hunks in the comment's file under the reply, and hides them again", () =>
    Effect.gen(function*() {
      const s = yield* showing({ adds: 3, dels: 1, files: 1, elsewhere: 0 })
      s.expect(HtmlLocator.role("button", { name: "Show fix +3 −1" })).toHaveAttribute("aria-expanded", "false")
        .expect(preview).toHaveCount(0)
        .click(HtmlLocator.role("button", { name: /Show fix/ }))
        .expect(HtmlLocator.role("button", { name: "Hide fix +3 −1" })).toHaveAttribute("aria-expanded", "true")
        .expect(preview).toExist()
        .expect(HtmlLocator.role("link", { name: /Whole fix/ })).toHaveCount(0)
        .click(HtmlLocator.role("button", { name: /Hide fix/ }))
        .expect(preview).toHaveAttribute("hidden", "hidden")
      const diff = s.get(preview).children?.find((child) => "key" in child)
      assert.deepStrictEqual(diff?.props, { reply, only: [open.path], layout: "unified" })
    }))

  it.effect("offers the whole fix once it is open, when the fix touched other files too", () =>
    Effect.gen(function*() {
      const s = yield* showing({ adds: 3, dels: 1, files: 2, elsewhere: 1 })
      s.click(HtmlLocator.role("button", { name: /Show fix/ }))
        .expect(HtmlLocator.role("link", { name: "Whole fix · 2 files" })).toHaveAttribute("href", wholeHref)
    }))

  it.effect("links only the whole fix when the fix left the comment's file alone", () =>
    Effect.gen(function*() {
      const s = yield* showing({ adds: 0, dels: 0, files: 1, elsewhere: 1 })
      s.expect(HtmlLocator.role("button", { name: /Show fix/ })).toHaveCount(0)
        .expect(HtmlLocator.role("link", { name: "Whole fix · 1 file" })).toHaveAttribute("href", wholeHref)
    }))

  it.effect("says No code changed when the fix changed nothing", () =>
    Effect.gen(function*() {
      const s = yield* showing({ adds: 0, dels: 0, files: 0, elsewhere: 0 })
      s.expect(Locator.className("thread-fix-none")).toHaveText("No code changed")
        .expect(HtmlLocator.role("button", { name: /Show fix/ })).toHaveCount(0)
    }))
})
