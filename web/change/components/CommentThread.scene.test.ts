import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { CommitSha, ReplyId } from "../../../src/domain/ids"
import { CommentThreadMessage, CommentThreadNoDeps, NewReplyId, ReplyToComment, SetResolution } from "./CommentThread"
import { commentAt, openAt } from "./testComments"

const change = { branch: "feature", base: "main", head: CommitSha.make("a1c9e2f") }
const open = openAt("c1", 53, 55)
const placeOfOpen = { chunk: open.chunk, path: open.path, range: open.range }
const box = HtmlLocator.role("textbox", { name: "Reply" })
const replyId = ReplyId.make("r-draft")

const replying = Effect.map(HtmlScene.make(CommentThreadNoDeps, { comment: open, change }), (s) =>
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
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: replied, change })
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
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: open, change })
      s.click(HtmlLocator.role("button", { name: "Resolve" }))
        .expectExact(SetResolution.make({ comment: open.id, change, resolution: "resolve" }))
        .resolve(SetResolution, CommentThreadMessage.SucceededResolution())
    }))

  it.effect("collapses an outdated comment, and shows the lines it was written on when opened", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: commentAt("c2", { _tag: "Outdated" }), change })
      s.expect(HtmlLocator.role("button", { name: /Outdated.*Show/ })).toExist()
        .expect(Locator.className("cc")).toHaveCount(0)
        .click(HtmlLocator.role("button", { name: /Outdated/ }))
        .expect(Locator.className("thread-written-lines"))
        .toHaveText("if (stale) { throw new VersionConflict()")
        .expect(Locator.className("tf-badge")).toHaveText("Outdated")
    }))

  it.effect("unresolves a resolved comment", () =>
    Effect.gen(function*() {
      const resolved = commentAt("c3", { _tag: "Resolved", place: null })
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: resolved, change })
      s.click(HtmlLocator.role("button", { name: /Resolved/ }))
        .click(HtmlLocator.role("button", { name: "Unresolve" }))
        .expectExact(SetResolution.make({ comment: resolved.id, change, resolution: "unresolve" }))
        .resolve(SetResolution, CommentThreadMessage.SucceededResolution())
    }))

  it.effect("labels a comment with the lines it sits on now, after a commit moved them", () =>
    Effect.gen(function*() {
      const moved = { ...open, state: { ...open.state, place: { ...placeOfOpen, range: { side: "new", start: 55, end: 57 } } } } as const
      const s = yield* HtmlScene.make(CommentThreadNoDeps, { comment: moved, change })
      s.expect(Locator.className("cc-range")).toHaveText("L55–57")
    }))
})
