import { agentProtocolRouter, type Stream } from '@agentclientprotocol/sdk/experimental/v2/unstable'
import type { SessionMcp } from './adapters/mcp-over-acp.ts'
import { buildV1App } from './adapters/v1/connection.ts'
import { buildV2App } from './adapters/v2/connection.ts'
import type { PiAcpAgent } from './core/agent.ts'

/** The SDK negotiates the version before either adapter opens a Pi session. */
export function connectPiAgent(stream: Stream) {
  let active: PiAcpAgent | undefined
  let mcp: SessionMcp | undefined
  const attach = (agent: PiAcpAgent, sessionMcp: SessionMcp) => {
    active?.dispose()
    active = agent
    mcp = sessionMcp
  }
  const dispose = () => {
    mcp?.connection.close()
    mcp = undefined
    active?.dispose()
    active = undefined
  }
  const writable: Stream['writable'] = new WritableStream({
    async write(message) {
      const output = stream.writable.getWriter()
      try {
        await output.write(message)
      } catch (error) {
        dispose()
        throw error
      } finally {
        output.releaseLock()
      }
      if (!('method' in message)) mcp?.sent(message.id, 'result' in message ? message.result : undefined)
    },
    close: () => stream.writable.close(),
    abort: reason => stream.writable.abort(reason)
  })
  const connection = agentProtocolRouter().withV1(buildV1App(attach)).withV2(buildV2App(attach)).connect({ readable: stream.readable, writable })
  void connection.closed.then(dispose)
  return { dispose }
}
