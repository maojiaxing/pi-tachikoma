import { agentProtocolRouter, type Stream } from '@agentclientprotocol/sdk/experimental/v2/unstable'
import { buildV1App } from './adapters/v1/connection.ts'
import { buildV2App } from './adapters/v2/connection.ts'
import type { PiAcpAgent } from './core/agent.ts'

/** The SDK negotiates the version before either adapter opens a Pi session. */
export function connectPiAgent(stream: Stream) {
  let active: PiAcpAgent | undefined
  const attach = (agent: PiAcpAgent) => {
    active?.dispose()
    active = agent
  }
  const dispose = () => {
    active?.dispose()
    active = undefined
  }
  const connection = agentProtocolRouter().withV1(buildV1App(attach)).withV2(buildV2App(attach)).connect(stream)
  void connection.closed.then(dispose)
  return { dispose }
}
