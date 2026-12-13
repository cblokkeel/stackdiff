import type { CommentState, CommentView } from "../../../src/domain/comments"
import { ChunkId, CommentId, CommitSha, FilePath } from "../../../src/domain/ids"

export const commitChunk = ChunkId.make("file:src/frames/commit.ts")
export const commitPath = FilePath.make("src/frames/commit.ts")

export const commentAt = (
  id: string,
  state: CommentState,
  range: CommentView["range"] = { side: "new", start: 2, end: 3 }
): CommentView => ({
  id: CommentId.make(id),
  chunk: commitChunk,
  path: commitPath,
  range,
  commit: CommitSha.make("a1c9e2f0000"),
  lines: ["if (stale) {", "  throw new VersionConflict()"],
  body: "VersionConflict should carry frameId",
  createdAt: 0,
  replies: [],
  unsent: false,
  deletable: false,
  fixedIn: [],
  fixes: [],
  state
})

export const openAt = (id: string, start: number, end: number): CommentView =>
  commentAt(id, {
    _tag: "Open",
    place: { chunk: commitChunk, path: commitPath, range: { side: "new", start, end } }
  }, { side: "new", start, end })
