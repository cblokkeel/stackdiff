import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api/Api"
import { thisBuild } from "./build"
import { ChangeState } from "./ChangeState"

const ChangeHandlers = HttpApiBuilder.group(
  Api,
  "change",
  Effect.fnUntraced(function*(handlers) {
    const state = yield* ChangeState
    return handlers.handleAll({
      view: () => Effect.succeed(state.views),
      chunk: ({ params, query }) => state.chunkFiles(params.hash, query),
      fix: ({ params }) => state.fixFiles(params.reply),
      approve: ({ payload }) => state.approve(payload),
      unapprove: ({ payload }) => state.unapprove(payload),
      setDiffSettings: ({ payload }) => state.setDiffSettings(payload),
      visit: ({ payload }) => state.visit(payload),
      comment: ({ payload }) => state.comment(payload),
      reply: ({ params, payload }) => state.reply(params.comment, payload),
      resolve: ({ params, payload }) => state.resolve(params.comment, payload.change),
      unresolve: ({ params, payload }) => state.unresolve(params.comment, payload.change),
      deleteComment: ({ params, payload }) => state.deleteComment(params.comment, payload.change),
      send: ({ payload }) => state.send(payload),
      plan: ({ payload }) => state.plan(payload),
      sendToAgent: ({ params, payload }) => state.sendToAgent(params.comment, payload),
      chat: ({ payload }) => state.chat(payload)
    })
  })
)

const SessionHandlers = HttpApiBuilder.group(
  Api,
  "session",
  Effect.fnUntraced(function*(handlers) {
    const state = yield* ChangeState
    return handlers.handleAll({
      open: ({ payload }) => state.openSession(payload),
      wait: ({ payload }) => Effect.map(state.wait(payload), (events) => ({ events })),
      reply: ({ params, payload }) => state.agentReply(params.comment, payload),
      chat: ({ params, payload }) => state.answerChat(params.message, payload),
      describe: ({ params, payload }) => state.describePr(params.number, payload),
      status: () => state.status,
      close: ({ payload }) => state.close(payload)
    })
  })
)

const PrHandlers = HttpApiBuilder.group(
  Api,
  "prs",
  Effect.fnUntraced(function*(handlers) {
    const state = yield* ChangeState
    return handlers.handleAll({
      open: ({ payload }) => state.openPr(payload),
      push: ({ params, payload }) => state.pushPr(params.number, payload),
      retarget: ({ params, payload }) => state.retargetPr(params.number, payload),
      askForDescriptions: ({ payload }) => state.askForDescriptions(payload),
      refresh: () => state.refreshPrs,
      shipSettings: () => state.shipSettings,
      setStackTool: ({ payload }) => state.setStackTool(payload.tool)
    })
  })
)

const SystemHandlers = HttpApiBuilder.group(
  Api,
  "system",
  (handlers) => handlers.handle("health", () => Effect.succeed({ version: thisBuild.version }))
)

export const Handlers = Layer.mergeAll(ChangeHandlers, SessionHandlers, PrHandlers, SystemHandlers)
