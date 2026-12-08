import { Effect, Layer, Ref, Schedule } from "effect"
import { perFileStack } from "../domain/stack"
import { changeView } from "../domain/view"
import { Git } from "../services/git/Git"
import { ChangeState } from "./ChangeState"

export const SyncedChangeState = (options: { readonly baseRef?: string | undefined }) =>
  Layer.effect(
    ChangeState,
    Effect.gen(function*() {
      const git = yield* Git
      const baseRef = options.baseRef ?? (yield* git.defaultBase)

      const readPosition = Effect.all({ head: git.head, base: git.mergeBase(baseRef), branch: git.branch })
      type Position = Effect.Success<typeof readPosition>

      const snapshotAt = Effect.fnUntraced(function*(position: Position) {
        const stack = perFileStack(yield* git.diff(position.base, position.head))
        const view = changeView({
          branch: position.branch,
          base: { ref: baseRef, sha: position.base },
          head: position.head,
          stack
        })
        return { view, stack }
      })

      const first = yield* readPosition
      const state = yield* ChangeState.make(yield* snapshotAt(first))
      const published = yield* Ref.make(first)

      const sync = Effect.gen(function*() {
        const position = yield* readPosition
        const last = yield* Ref.get(published)
        if (position.head === last.head && position.base === last.base && position.branch === last.branch) return
        yield* state.publish(yield* snapshotAt(position))
        yield* Ref.set(published, position)
      }).pipe(Effect.catch((error) => Effect.logWarning("stackdiff sync failed, retrying", error)))

      yield* sync.pipe(Effect.repeat(Schedule.spaced("1 second")), Effect.forkScoped)
      return state
    })
  )
