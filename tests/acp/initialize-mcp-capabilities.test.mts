import test from 'node:test'
import assert from 'node:assert/strict'
import { initializeV1 } from './helpers/initialize-v1.mts'

test('v1 initialize advertises the http MCP capability pi natively supports', async t => {
  const { result } = await initializeV1(t)
  assert.equal(result.agentCapabilities?.mcpCapabilities?.acp, true)
  assert.equal(result.agentCapabilities?.mcpCapabilities?.http, true)
  assert.equal(result.agentCapabilities?.mcpCapabilities?.sse, false)
})
