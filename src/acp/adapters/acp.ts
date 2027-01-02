import { randomUUID } from 'node:crypto'
import { McpOverAcpCaller, RequestError, type AgentRequestContext, type McpRequestOptions } from '@agentclientprotocol/sdk/unstable'
import { McpOverAcpHttpBridge } from '@agentclientprotocol/sdk/experimental/mcp-http'
import type { BindMcp, McpBinding } from '../core/contracts.ts'

type Context = Parameters<McpOverAcpCaller['request']>[0]
type Setup = Pick<AgentRequestContext<{ sessionId?: string; cwd: string }>, 'requestId' | 'method' | 'params' | 'signal'>
type Scope = { sessionId?: string; signal: AbortSignal }

/** One caller/listener per ACP connection. The SDK authenticates the virtual ID;
 * only a live binding can translate it to the peer's actual server ID. */
export class SessionMcp extends McpOverAcpCaller {
  private readonly bridge = new McpOverAcpHttpBridge(this)
  private readonly routes = new Map<string, { serverId: string; scope: Scope }>()
  private readonly pending = new Map<Setup['requestId'], { sessionId?: string; confirm(result: unknown): void }>()
  readonly connection: { client: Context; signal: AbortSignal; close(): void }

  constructor(connection: SessionMcp['connection']) {
    super()
    this.connection = connection
  }

  binder({ requestId, method, params, signal: setupSignal }: Setup): BindMcp {
    const existingId = method === 'session/load' || method === 'session/resume' ? params.sessionId : undefined
    // Active resume skips binding, so reject overlaps before entering the agent.
    if (existingId && [...this.pending.values()].some(setup => setup.sessionId === existingId)) {
      throw RequestError.invalidParams('Session restoration already in progress')
    }
    return async servers => {
      const { client } = this.connection
      const signal = AbortSignal.any([this.connection.signal, setupSignal])
      signal.throwIfAborted()
      if (this.pending.has(requestId)) throw RequestError.invalidParams('Duplicate MCP setup request')
      const controller = new AbortController()
      const scope: Scope = { signal: controller.signal }
      const endpoints: McpBinding['endpoints'] = new Map()
      const ids: string[] = []
      const revoke = () => {
        if (controller.signal.aborted) return
        signal.removeEventListener('abort', revoke)
        if (this.pending.get(requestId)?.confirm === confirm) this.pending.delete(requestId)
        for (const id of ids) this.routes.delete(id)
        controller.abort(signal.reason)
      }
      const confirm = (result: unknown) => {
        const id = existingId ?? (result && typeof result === 'object' && 'sessionId' in result ? result.sessionId : undefined)
        if (result == null || typeof id !== 'string' || !id) return revoke()
        scope.sessionId = id
      }
      this.pending.set(requestId, { sessionId: existingId, confirm })
      signal.addEventListener('abort', revoke, { once: true })
      try {
        for (const { name, serverId } of servers) {
          const id = randomUUID()
          const endpoint = await this.bridge.toHttp(client, { type: 'acp', name, serverId: id })
          scope.signal.throwIfAborted()
          ids.push(id)
          this.routes.set(id, { serverId, scope })
          endpoints.set(name, endpoint)
        }
        return { endpoints, signal: scope.signal, revoke }
      } catch (error) {
        revoke()
        throw error
      }
    }
  }

  /** Returning from a handler is too early: wait for the actual setup response write. */
  sent(id: Setup['requestId'], result: unknown): void {
    const confirm = this.pending.get(id)?.confirm
    this.pending.delete(id)
    confirm?.(result)
  }

  override async request(context: Context, id: string, method: string, params?: Record<string, unknown> | null, options: McpRequestOptions = {}) {
    const route = this.routes.get(id)
    if (!route) throw new RequestError(-32002, 'MCP binding closed')
    const { scope, serverId } = route
    if (!scope.sessionId && method !== 'server/discover' && method !== 'tools/list') {
      throw new RequestError(-32602, 'MCP session not active')
    }
    const signal = options.signal ? AbortSignal.any([scope.signal, options.signal]) : scope.signal
    signal.throwIfAborted()
    // SDK cancellation is cooperative. Stop streaming and discard even a late success.
    let abort!: () => void
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(RequestError.requestCancelled())
      signal.addEventListener('abort', abort, { once: true })
    })
    try {
      const response = super.request(context, serverId, method, params, {
        ...options, signal, sessionId: scope.sessionId,
        onNotification: notification => { if (!signal.aborted) options.onNotification?.(notification) }
      })
      return await Promise.race([response, cancelled])
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
}
