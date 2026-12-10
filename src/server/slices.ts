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

interface SliceCommit extends Slice {
  readonly parents: ReadonlyArray<CommitSha>
  readonly message: string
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

export const buildSlice = Effect.fnUntraced(function*(slice: SliceCommit) {
  const git = yield* Git
  return yield* git.commitTree({ tree: yield* sliceTree(slice), parents: slice.parents, message: slice.message })
})

interface Landed {
  readonly commit: CommitSha
  readonly built: CommitSha
}

export const keepingWhatLanded = Effect.fnUntraced(function*(fresh: CommitSha, landed: ReadonlyArray<Landed>, message: string) {
  const git = yield* Git
  let commit = fresh
  for (const under of landed) {
    if (under.built === under.commit) continue
    const tree = yield* git.mergeTree({ base: under.built, ours: under.commit, theirs: commit })
    commit = yield* git.commitTree({ tree, parents: yield* git.parentsOf(fresh), message })
  }
  return commit
})

export const restackOnto = Effect.fnUntraced(function*(restack: {
  readonly below: CommitSha
  readonly onto: CommitSha
  readonly top: CommitSha
  readonly message: string
}) {
  const git = yield* Git
  const tree = yield* git.mergeTree({ base: restack.below, ours: restack.onto, theirs: restack.top })
  return yield* git.commitTree({ tree, parents: [restack.top, restack.onto], message: restack.message })
})
