import { Schema } from "effect"
import { KeyValueStore } from "effect/persistence"
import { Atom } from "effect/reactivity"
import { UiAtom } from "effect/ui"

const browserStorage = Atom.runtime(KeyValueStore.layerStorage(() => localStorage))

export const ResolvedShown = UiAtom.share(
  Atom.kvs({
    runtime: browserStorage,
    key: "stackdiff.threads.showResolved",
    schema: Schema.Boolean,
    defaultValue: () => false
  }),
  { name: "ResolvedShown", schema: Schema.Boolean }
)
