import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Popover } from "effect/ui/kit"
import { DiffSettings } from "../../../src/domain/review"
import { SegmentedControl } from "../../kit/SegmentedControl"
import { SettingRow } from "../../kit/SettingRow"
import { Switch } from "../../kit/Switch"
import { ViewMenuTriggerContent } from "../../kit/ViewMenuTrigger"
import { LiveChange } from "../queries/LiveChange"
import { ApiClient } from "../services/ApiClient"
import "./DiffSettingsMenu.css"

export const DiffSettingsMenuMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  ChoseSettings: { settings: DiffSettings },
  SucceededSaveSettings: {},
  FailedSaveSettings: {}
})

export class SaveDiffSettings extends Command.Service<SaveDiffSettings>()(
  "stackdiff/web/change/SaveDiffSettings",
  { args: { settings: DiffSettings }, success: DiffSettingsMenuMessage, mode: "queue" }
) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* ApiClient
    return ({ settings }) =>
      api.change.setDiffSettings({ payload: settings }).pipe(
        Effect.match({
          onSuccess: () => DiffSettingsMenuMessage.SucceededSaveSettings(),
          onFailure: () => DiffSettingsMenuMessage.FailedSaveSettings()
        })
      )
  }))
}

const layoutName = { unified: "Unified", split: "Split" } as const

const summary = (settings: DiffSettings) =>
  `${layoutName[settings.layout]}${settings.whitespace === "hide" ? " · no whitespace" : ""}`

const chose = (settings: DiffSettings) => DiffSettingsMenuMessage.ChoseSettings({ settings })

const Rows = <M>(h: Html.H<M>, settings: DiffSettings, choose: (settings: DiffSettings) => M) => [
  SettingRow(h, {
    label: "Layout",
    hint: "One column, or old and new side by side",
    control: SegmentedControl(h, {
      label: "Layout",
      segments: (["unified", "split"] as const).map((layout) => ({
        label: layoutName[layout],
        active: settings.layout === layout,
        onClick: choose({ ...settings, layout })
      }))
    })
  }),
  SettingRow(h, {
    label: "Hide whitespace",
    hint: "Skip lines that only change spacing",
    control: Switch(h, {
      label: "Hide whitespace",
      on: settings.whitespace === "hide",
      onClick: choose({ ...settings, whitespace: settings.whitespace === "hide" ? "show" : "hide" })
    })
  })
]

export const DiffSettingsMenuNoDeps = Html.component({
  name: "DiffSettingsMenu",
  model: Schema.Struct({ open: Schema.Boolean, failed: Schema.Boolean }),
  message: DiffSettingsMenuMessage,
  queries: { change: { query: LiveChange, args: () => ({}) } }
}).make({
  init: () => ({ open: false, failed: false }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    ChoseSettings: ($, { settings }) => $.evolve({ failed: false }).run(SaveDiffSettings.make({ settings })),
    SucceededSaveSettings: ($) => $.model,
    FailedSaveSettings: ($) => $.evolve({ failed: true })
  },
  view: (h, model) => {
    if (!AsyncResult.isSuccess(h.queries.change)) return h.div.class("dsm")
    const { settings } = h.queries.change.value
    return Popover(h, {
      props: { open: model.open, side: "bottom", align: "end", sideOffset: 6 },
      onEmit: {
        RequestedOpen: () => DiffSettingsMenuMessage.RequestedOpen(),
        RequestedClose: () => DiffSettingsMenuMessage.RequestedClose(),
        Settled: () => undefined
      },
      view: (popover) =>
        h.div.class("dsm").children(
          popover.trigger({ element: h.button.class("vmt").attr("aria-label", `Diff view: ${summary(settings)}`) })
            .children(...ViewMenuTriggerContent(h, { label: "Diff", value: summary(settings) })),
          popover.portal(h.div)?.children(
            popover.positioner(h.div).children(
              popover.popup(h.div.class("dsm-popup")).children(
                h.div.class("dsm-head").children(
                  popover.title(h.h2.class("dsm-title")).children("Diff view"),
                  h.span.class("dsm-scope").children("all chunks")
                ),
                ...Rows(h, settings, chose),
                model.failed && h.p.class("dsm-error").attr("role", "alert").children("Couldn't save the diff view.")
              )
            )
          )
        )
    })
  }
})

export const DiffSettingsMenu = DiffSettingsMenuNoDeps.pipe(
  Component.provide(Layer.mergeAll(LiveChange.layer, SaveDiffSettings.layer).pipe(Layer.provide(ApiClient.layer)))
)
