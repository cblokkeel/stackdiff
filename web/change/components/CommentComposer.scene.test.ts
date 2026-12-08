import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { ChunkId, CommitSha, FilePath } from "../../../src/domain/ids"
import {
  CommentComposerEvents,
  CommentComposerMessage,
  CommentComposerNoDeps,
  FocusOnceShown,
  WriteComment
} from "./CommentComposer"

const props = {
  change: { branch: "feature", base: "main", head: CommitSha.make("a1c9e2f") },
  chunk: ChunkId.make("file:src/frames/commit.ts"),
  path: FilePath.make("src/frames/commit.ts"),
  range: { side: "new", start: 53, end: 55 }
} as const

const box = HtmlLocator.role("textbox", { name: "Comment" })

describe("CommentComposer (S-11)", () => {
  it.effect("saves the comment on ⌘↵ with the range and the change on screen, then closes", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(CommentComposerNoDeps, props)
      s.expectMount(FocusOnceShown())
        .expect(HtmlLocator.role("form", { name: "Comment on L53–55" })).toExist()
        .type(box, "  VersionConflict should carry frameId ")
        .keydown(box, "Enter", { meta: true })
        .expectExact(WriteComment.make({ ...props, body: "VersionConflict should carry frameId" }))
        .resolve(WriteComment, CommentComposerMessage.SucceededComment())
        .emitted(CommentComposerEvents.Closed())
    }))

  it.effect("closes on Esc without saving", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(CommentComposerNoDeps, props)
      s.expectMount(FocusOnceShown())
        .type(box, "never mind")
        .keydown(box, "Escape")
        .emitted(CommentComposerEvents.Closed())
    }))

  it.effect("does nothing for an empty comment", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(CommentComposerNoDeps, props)
      s.expectMount(FocusOnceShown())
        .type(box, "   ")
        .click(HtmlLocator.role("button", { name: /Comment/ }))
        .expectExact()
    }))

  it.effect("keeps the draft and says nothing was saved when the branch changed", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(CommentComposerNoDeps, props)
      s.expectMount(FocusOnceShown())
        .type(box, "A nit")
        .submit(box)
        .resolve(WriteComment, CommentComposerMessage.FailedComment({ failure: "ChangeMoved" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The branch changed before your comment was saved. Nothing was saved.")
        .expect(box).toHaveValue("A nit")
    }))
})
