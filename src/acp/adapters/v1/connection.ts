import {
  agent as agentApp, methods, PROTOCOL_VERSION,
  type AgentApp, type AgentContext, type InitializeResponse
} from '@agentclientprotocol/sdk/unstable'
import { PiAcpAgent } from '../../core/agent.ts'
import type { AcpClient } from '../../core/contracts.ts'
import { getAuthMethods } from '../../core/auth.ts'
import { wireRequest } from '../request.ts'
import { configOption, promptResponse, sessionResponse, translateUpdate } from './wire.ts'

function createV1AcpClient(client: AgentContext, signal: AbortSignal, resolveSessionId: (sessionId: string) => string): AcpClient {
  return {
    signal,
    sessionUpdate: async ({ sessionId, update }) => {
      // v1 degrades child targetSessionId back to the enclosing root sessionId (with legacy _meta pointers).
      const translated = translateUpdate(update)
      if (translated) await client.notify(methods.client.session.update, { sessionId, update: translated })
    },
    requestPermission: params => client.request(methods.client.session.requestPermission, { ...params, sessionId: resolveSessionId(params.sessionId) }),
    createElicitation: params => client.request(methods.client.elicitation.create, { ...params, sessionId: resolveSessionId(params.sessionId) })
  }
}

// Older v1 setup clients already send initial options; Pi has historically ignored them.
function sessionRequest<T extends { cwd: string }>(params: T & { configOptions?: unknown }) {
  const { configOptions, ...rest } = params
  return rest
}

export function buildV1App(onAgent: (agent: PiAcpAgent) => void): AgentApp {
  let agent: PiAcpAgent
  return agentApp()
    .onConnect(context => {
      agent = new PiAcpAgent(createV1AcpClient(context.client, context.signal, sessionId => agent?.rootSessionIdFor(sessionId) ?? sessionId))
      onAgent(agent)
    })
    .onRequest(methods.agent.initialize, async ctx => {
      const capabilities = ctx.params.clientCapabilities ?? {}
      const agentInfo = await wireRequest(agent.initialize(capabilities))
      const authStatus = { kind: 'api_key', label: 'pi', detail: 'provider credentials managed by pi' }
      const response: InitializeResponse = {
        protocolVersion: PROTOCOL_VERSION,
        agentInfo,
        authMethods: getAuthMethods({
          supportsTerminalAuthMeta: capabilities._meta?.['terminal-auth'] === true
        }),
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true, sse: false },
          promptCapabilities: {
            image: true,
            audio: false,
            embeddedContext: process.env.PI_ACP_ENABLE_EMBEDDED_CONTEXT === 'true'
          },
          sessionCapabilities: { list: {}, delete: {}, resume: {}, close: {}, fork: {} },
          _meta: { authStatus }
        }
      }
      setTimeout(() => { void ctx.client.notify('_auth/status_update', { authStatus }).catch(() => {}) }, 0)
      return response
    })
    .onRequest(methods.agent.authenticate, () => ({}))
    .onRequest(methods.agent.providers.list, () => ({ providers: [] }))
    .onRequest(methods.agent.session.new, async ctx => sessionResponse(await wireRequest(agent.newSession(sessionRequest(ctx.params)))))
    .onRequest(methods.agent.session.load, async ctx => sessionResponse(await wireRequest(agent.loadSession(sessionRequest(ctx.params)))))
    .onRequest(methods.agent.session.resume, async ctx => sessionResponse(await wireRequest(agent.resumeSession(sessionRequest(ctx.params)))))
    .onRequest(methods.agent.session.close, ctx => wireRequest(agent.closeSession(ctx.params)))
    .onRequest(methods.agent.session.list, ctx => wireRequest(agent.listSessions(ctx.params)))
    .onRequest(methods.agent.session.delete, ctx => wireRequest(agent.deleteSession(ctx.params)))
    .onRequest(methods.agent.session.fork, async ctx => sessionResponse(await wireRequest(agent.forkSession(sessionRequest(ctx.params)))))
    .onRequest(methods.agent.session.setMode, ctx => wireRequest(agent.setSessionMode(ctx.params)))
    .onRequest(methods.agent.session.setConfigOption, async ctx => {
      const response = await wireRequest(agent.setSessionConfigOption(ctx.params))
      return { ...response, configOptions: response.configOptions.map(configOption) }
    })
    .onRequest(methods.agent.session.prompt, async ctx => promptResponse(await wireRequest(agent.prompt(ctx.params, ctx.signal))))
    .onNotification(methods.agent.session.cancel, ctx => agent.cancel(ctx.params))
}
