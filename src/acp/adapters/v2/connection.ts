import {
  agent as agentApp, methods, PROTOCOL_VERSION, RequestError,
  type AgentApp, type AgentContext, type NewSessionResponse, type ResumeSessionResponse, type SessionStatusResponse, type StateUpdate
} from '@agentclientprotocol/sdk/experimental/v2/unstable'
import { PiAcpAgent } from '../../core/agent.ts'
import type { AcpClient } from '../../core/contracts.ts'
import { SessionMcp } from '../mcp-over-acp.ts'
import { wireRequest } from '../request.ts'
import {
  capabilities, clientCapabilities, configRequest, elicitationResponse, permissionRequest,
  permissionResponse, promptRequest, sessionRequest, terminalUpdates, translateUpdate
} from './wire.ts'

function createV2AcpClient(client: AgentContext, signal: AbortSignal): AcpClient {
  return {
    signal,
    sessionUpdate: async ({ sessionId, update }) => {
      const targetSessionId = update.targetSessionId ?? sessionId
      for (const terminal of terminalUpdates(update)) await client.notify(methods.client.session.update, { sessionId: targetSessionId, update: terminal })
      const translated = translateUpdate(update)
      if (translated) await client.notify(methods.client.session.update, { sessionId: targetSessionId, update: translated })
    },
    requestPermission: async params => permissionResponse(await client.request(methods.client.session.requestPermission, permissionRequest(params))),
    createElicitation: async params => elicitationResponse(await client.request(methods.client.elicitation.create, params))
  }
}

export function buildV2App(onAgent: (agent: PiAcpAgent, mcp: SessionMcp) => void): AgentApp {
  let agent: PiAcpAgent
  let mcp: SessionMcp
  return agentApp()
    .onConnect(context => {
      agent = new PiAcpAgent(createV2AcpClient(context.client, context.signal))
      mcp = new SessionMcp(context)
      onAgent(agent, mcp)
    })
    .onNotification(methods.agent.mcp.message, ctx => mcp.handleNotification(ctx))
    .onRequest(methods.agent.initialize, async ctx => ({
      protocolVersion: PROTOCOL_VERSION,
      info: await wireRequest(agent.initialize(clientCapabilities(ctx.params.capabilities))),
      capabilities: capabilities()
    }))
    .onRequest(methods.agent.session.new, async (ctx): Promise<NewSessionResponse> => {
      const { sessionId, configOptions } = await wireRequest(agent.newSession({ ...sessionRequest(ctx.params), bindMcp: mcp.binder(ctx) }))
      return { sessionId, configOptions }
    })
    .onRequest(methods.agent.session.list, ctx => wireRequest(agent.listSessions(ctx.params)))
    .onRequest(methods.agent.session.delete, ctx => wireRequest(agent.deleteSession(ctx.params)))
    .onRequest(methods.agent.session.fork, async ctx => {
      if (ctx.params.cursorId != null) throw RequestError.invalidParams('Fork cursors are not supported')
      const { sessionId, configOptions } = await wireRequest(agent.forkSession({ ...sessionRequest(ctx.params), bindMcp: mcp.binder(ctx), sessionId: ctx.params.sessionId }))
      return { sessionId, configOptions }
    })
    .onRequest(methods.agent.session.resume, async (ctx): Promise<ResumeSessionResponse> => {
      const { configOptions } = await wireRequest(agent.resumeSession({ ...sessionRequest(ctx.params), bindMcp: mcp.binder(ctx), sessionId: ctx.params.sessionId, replayFrom: ctx.params.replayFrom }))
      return { configOptions }
    })
    .onRequest(methods.agent.session.close, ctx => wireRequest(agent.closeSession(ctx.params)))
    .onRequest(methods.agent.session.options, ctx => wireRequest(agent.sessionOptions(ctx.params, ctx.signal)))
    .onRequest(methods.agent.session.status, async (ctx): Promise<SessionStatusResponse> => {
      const { state, ...result } = await wireRequest(agent.sessionStatus(ctx.params))
      return { ...result, ...(state ? { state: state as StateUpdate } : {}) }
    })
    .onRequest(methods.agent.session.setTitle, ctx => wireRequest(agent.setSessionTitle(ctx.params)))
    .onRequest(methods.agent.session.setConfigOption, ctx => wireRequest(agent.setSessionConfigOption(configRequest(ctx.params))))
    .onRequest(methods.agent.session.prompt, async ctx => {
      const result = await wireRequest(agent.prompt(promptRequest(ctx.params), ctx.signal))
      return { messageId: result.userMessageId }
    })
    .onNotification(methods.agent.session.cancel, ctx => agent.cancel(ctx.params))
}
