import type { Renderer } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Button } from "./Button"
import "./ChatInput.css"

const sendOff = (props: { readonly off: boolean; readonly hint: string; readonly value: string }) => {
  if (props.off) return { disabled: props.hint }
  return props.value.trim() === "" ? { disabled: "Write a message first." } : {}
}

export const ChatInput = <M>(h: Html.H<M>, props: {
  readonly context: string
  readonly onDropContext?: M
  readonly placeholder: string
  readonly hint: string
  readonly value: string
  readonly off: boolean
  readonly sending: boolean
  readonly field: Renderer.Ref<HTMLTextAreaElement>
  readonly onInput: (value: string) => M
  readonly onSend: M
}) =>
  h.div.class("ci").attr("data-off", `${props.off}`).children(
    h.span.class("ci-chip").children(
      props.context,
      props.onDropContext !== undefined &&
        h.button.class("ci-chip-drop").attr("type", "button").attr("aria-label", `Drop ${props.context}`)
          .on("click", props.onDropContext)
    ),
    h.textarea.class("ci-field").ref(props.field).attr("aria-label", props.placeholder).attr("placeholder", props.placeholder)
      .attr("rows", "2")
      .attr("disabled", props.off ? "" : undefined)
      .value(props.value)
      .on("input", ({ value }) => props.onInput(value))
      .on(
        "keydown",
        ({ key, shift, composing }) => key === "Enter" && !shift && !composing ? props.onSend : undefined,
        { preventDefault: true }
      ),
    h.div.class("ci-foot").children(
      h.span.class("ci-hint").children(props.hint),
      h.span.class("ci-send").children(
        Button(h, {
          tone: "primary",
          label: props.sending ? "Sending…" : "Send",
          keyshortcuts: "Enter",
          onClick: props.onSend,
          busy: props.sending,
          ...sendOff(props)
        })
      )
    )
  )
