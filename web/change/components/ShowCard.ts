import { Effect, Queue, Schema, Stream } from "effect"
import { Mount } from "effect/ui"

const flash: Keyframe[] = [
  { outline: "2px solid var(--color-accent)", outlineOffset: "4px" },
  { outline: "2px solid transparent", outlineOffset: "4px" }
]

const afterLayout = (run: () => void) => requestAnimationFrame(() => requestAnimationFrame(run))

export const ShowCard = Mount.makeStream(
  "ShowCard",
  { args: { jump: Schema.Int } },
  (node: HTMLElement, _args, changes) =>
    Stream.callback<void>(Effect.fnUntraced(function*(queue) {
      let shown: number | null = null
      yield* Stream.runForEach(changes, ({ jump }) =>
        Effect.sync(() => {
          if (jump === shown) return
          shown = jump
          Queue.offerUnsafe(queue, undefined)
          afterLayout(() => {
            node.scrollIntoView({ block: "center" })
            node.animate(flash, { duration: 1600, easing: "ease-out" })
          })
        })).pipe(Effect.forkScoped)
    }))
)
