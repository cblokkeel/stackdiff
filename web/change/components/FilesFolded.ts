import { Schema } from "effect"
import { KeyValueStore } from "effect/persistence"
import { Atom } from "effect/reactivity"
import { UiAtom } from "effect/ui"

const browserStorage = Atom.runtime(KeyValueStore.layerStorage(() => localStorage))

export const FilesFolded = UiAtom.share(
  Atom.kvs({
    runtime: browserStorage,
    key: "stackdiff.rail.filesFolded",
    schema: Schema.Boolean,
    defaultValue: () => true
  }),
  { name: "FilesFolded", schema: Schema.Boolean }
)
