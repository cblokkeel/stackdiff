import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { ChunkId, CommentId, CommitSha, FilePath } from "../../../src/domain/ids"
import {
  CommentComposerEvents,
  CommentComposerMessage,
  CommentComposerNoDeps,
  FocusOnceShown,
  NewCommentId,
  WriteComment
} from "./CommentComposer"

const props = {
  change: { branch: "feature", base: "main", head: CommitSha.make("a1c9e2f") },
  chunk: ChunkId.make("file:src/frames/commit.ts"),
  path: FilePath.make("src/frames/commit.ts"),
  range: { side: "new", start: 53, end: 55 }
} as const

const box = HtmlLocator.role("textbox", { name: "Comment" })

const id = CommentId.make("c-draft")

const opened = Effect.map(HtmlScene.make(CommentComposerNoDeps, props), (s) =>
  s.expectMount(FocusOnceShown())
    .expectExact(NewCommentId.make())
    .resolve(NewCommentId, CommentComposerMessage.MadeDraftId({ id })))

describe("CommentComposer (S-11)", () => {
  it.effect("saves the comment on ⌘↵ with the range and the change on screen, then closes", () =>
    Effect.gen(function*() {
      const s = yield* opened
      s.expect(HtmlLocator.role("form", { name: "Comment on L53–55" })).toExist()
        .type(box, "  VersionConflict should carry frameId ")
        .keydown(box, "Enter", { meta: true })
        .expectExact(WriteComment.make({ ...props, id, body: "VersionConflict should carry frameId" }))
        .resolve(WriteComment, CommentComposerMessage.SucceededComment())
        .emitted(CommentComposerEvents.Closed())
    }))

  it.effect("closes on Esc without saving", () =>
    Effect.gen(function*() {
      const s = yield* opened
      s.type(box, "never mind")
        .keydown(box, "Escape")
        .emitted(CommentComposerEvents.Closed())
    }))

  it.effect("does nothing for an empty comment", () =>
    Effect.gen(function*() {
      const s = yield* opened
      s.type(box, "   ")
        .click(HtmlLocator.role("button", { name: /Comment/ }))
        .expectExact()
    }))

  it.effect("keeps the draft and says nothing was saved when the branch changed", () =>
    Effect.gen(function*() {
      const s = yield* opened
      s.type(box, "A nit")
        .submit(box)
        .resolve(WriteComment, CommentComposerMessage.FailedComment({ failure: "ChangeMoved" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The branch changed before your comment was saved. Nothing was saved.")
        .expect(box).toHaveValue("A nit")
    }))

  it.effect("retries with the draft's id after Couldn't save, so a save that did land is not duplicated", () =>
    Effect.gen(function*() {
      const s = yield* opened
      s.type(box, "A nit")
        .submit(box)
        .resolve(WriteComment, CommentComposerMessage.FailedComment({ failure: "Unsaved" }))
        .submit(box)
        .expectExact(WriteComment.make({ ...props, id, body: "A nit" }))
        .resolve(WriteComment, CommentComposerMessage.SucceededComment())
        .emitted(CommentComposerEvents.Closed())
    }))
})
