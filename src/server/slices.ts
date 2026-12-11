import { Effect, Schema } from "effect"
import { FilePath } from "../domain/ids"
import type { ChunkId, CommitSha } from "../domain/ids"
import { applyHunks, type SliceFile, sliceFiles } from "../domain/ship"
import type { Stack } from "../domain/stack"
import { Git, type TreeChange } from "../services/git/Git"

export class SliceDoesNotApply extends Schema.TaggedError<SliceDoesNotApply>()("SliceDoesNotApply", {
  path: FilePath
}) {}

interface Slice {
  readonly stack: Stack
  readonly chunks: ReadonlyArray<ChunkId>
  readonly base: CommitSha
  readonly head: CommitSha
}

const removed = (path: FilePath | null): ReadonlyArray<TreeChange> => path === null ? [] : [{ path, entry: null }]

const changesFor = Effect.fnUntraced(function*(file: SliceFile, slice: Slice) {
  const git = yield* Git
  switch (file._tag) {
    case "Removed":
      return removed(file.path)
    case "FromHead":
      return [{ path: file.path, entry: yield* git.entryAt(slice.head, file.path) }, ...removed(file.drop)]
    case "Applied": {
      const base = file.from === null ? "" : yield* git.readFile(slice.base, file.from)
      const atHead = yield* git.entryAt(slice.head, file.path)
      const head = atHead === null ? null : yield* git.readFile(slice.head, file.path)
      const text = applyHunks(base, file.hunks, head)
      if (text === null) return yield* new SliceDoesNotApply({ path: file.path })
      const before = file.from === null ? atHead : yield* git.entryAt(slice.base, file.from)
      const entry = { mode: before?.mode ?? "100644", blob: yield* git.writeBlob(text) }
      return [{ path: file.path, entry }, ...removed(file.drop)]
    }
  }
})

export const sliceTree = Effect.fnUntraced(function*(slice: Slice) {
  const git = yield* Git
  const changes = yield* Effect.forEach(sliceFiles(slice.stack.chunks, slice.chunks), (file) => changesFor(file, slice))
  return yield* git.writeTree(slice.base, changes.flat())
})

export const buildLevel = Effect.fnUntraced(function*(level: Omit<Slice, "chunks"> & {
  readonly below: ReadonlyArray<ChunkId>
  readonly chunk: ChunkId
  readonly parent: CommitSha
  readonly message: string
}) {
  const git = yield* Git
  const { below, chunk, parent, message } = level
  const sliceOf = (chunks: ReadonlyArray<ChunkId>) =>
    sliceTree({ ...level, chunks }).pipe(Effect.flatMap((tree) => git.commitTree({ tree, parents: [level.base], message })))
  const tree = yield* git.mergeTree({ base: yield* sliceOf(below), ours: parent, theirs: yield* sliceOf([...below, chunk]) })
  return yield* git.commitTree({ tree, parents: [parent], message })
})
