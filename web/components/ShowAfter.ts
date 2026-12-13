import { Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import "./ShowAfter.css"

export const ShowAfterMessage = UiSchema.TaggedEnum({ Waited: {} })

export const WaitToShow = Command.make(
  "WaitToShow",
  { args: { millis: Schema.Number } },
  ({ millis }) => Effect.sleep(millis).pipe(Effect.as(ShowAfterMessage.Waited()))
)

export const ShowAfter = Html.component({
  name: "ShowAfter",
  props: Schema.Struct({ millis: Schema.Number }),
  model: Schema.Struct({ shown: Schema.Boolean }),
  message: ShowAfterMessage,
  slots: ["body"]
}).make({
  init: ($) => $.set({ shown: false }).run(WaitToShow.make({ millis: $.props.millis })),
  update: { Waited: () => ({ shown: true }) },
  view: (h, model) => h.div.class("show-after").attr("data-shown", String(model.shown)).children(h.slots.body)
})
