import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { ClientCapabilities, InitializeResponse } from '@agentclientprotocol/sdk/unstable'
import { startWire } from './wire.mts'

export async function initializeV1(t: TestContext, clientCapabilities?: ClientCapabilities) {
  const wire = await startWire()
  t.after(() => wire.server.dispose())
  const reply = await wire.request(1, 'initialize', { protocolVersion: 1, clientCapabilities })
  assert.ok(reply.result, JSON.stringify(reply.error))
  return { wire, result: reply.result as InitializeResponse }
}
