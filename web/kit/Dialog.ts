import type { View } from "effect/ui"
import { type Html, HtmlKeyboard } from "effect/ui/html"
import { Dialog } from "effect/ui/kit"
import "./Dialog.css"

export const ConfirmDialog = <M, B extends View.Children<M>, A extends View.Children<M>>(h: Html.H<M>, options: {
  readonly key: string
  readonly open: boolean
  readonly eyebrow: string
  readonly title: string
  readonly meta: string
  readonly note: string
  readonly body: B
  readonly actions: A
  readonly onSubmit: M
  readonly onClose: M
}) =>
  Dialog(h, {
    key: options.key,
    props: { open: options.open },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => options.onClose,
      Settled: () => undefined
    },
    view: (dialog) =>
      h.div.style({ display: "contents" }).children(
        dialog.portal(h.div)?.children(
          dialog.backdrop(h.div.class("dlg-backdrop")),
          dialog.viewport(h.div.class("dlg-viewport")).children(
            dialog.popup(h.div.class("dlg"))
              .on("keydown", HtmlKeyboard.shortcuts([{ key: "Enter", mod: true, message: options.onSubmit, whileTyping: true }]))
              .children(
              h.header.class("dlg-head").children(
                h.div.class("dlg-titles").children(
                  h.span.class("dlg-eyebrow").children(options.eyebrow),
                  dialog.title(h.h2.class("dlg-title")).children(options.title)
                ),
                h.span.class("dlg-meta").children(options.meta),
                dialog.close(h.button.class("dlg-close").attr("aria-label", "Close"))
              ),
              h.div.class("dlg-body").children(options.body),
              h.footer.class("dlg-foot").children(
                h.span.class("dlg-note").children(h.span.class("dlg-lock").attr("aria-hidden", "true"), options.note),
                h.span.class("dlg-actions").children(options.actions)
              )
            )
          )
        )
      )
  })
