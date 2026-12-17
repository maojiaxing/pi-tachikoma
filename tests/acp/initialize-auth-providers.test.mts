import test from 'node:test'
import assert from 'node:assert/strict'
import { initializeV1 } from './helpers/initialize-v1.mts'

test('v1 initialize advertises an auth identity and pushes _auth/status_update', async t => {
  const { result, wire } = await initializeV1(t)
  const marker = result.agentCapabilities?._meta?.authStatus as { kind?: string; label?: string }
  assert.equal(marker.kind, 'api_key')
  assert.equal(marker.label, 'pi')
  const push = await wire.waitFor(message => message.method === '_auth/status_update')
  const pushed = (push.params as { authStatus: { kind: string; label: string } }).authStatus
  assert.equal(pushed.kind, 'api_key')
  assert.equal(pushed.label, 'pi')
})

test('v1 providers/list returns an empty catalog', async t => {
  const { wire } = await initializeV1(t)
  assert.deepEqual((await wire.request(2, 'providers/list', {})).result, { providers: [] })
})
