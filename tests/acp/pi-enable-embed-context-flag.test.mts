import test, { afterEach, beforeEach, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { initializeV1 } from './helpers/initialize-v1.mts'

beforeEach(() => {
  delete process.env.PI_ACP_ENABLE_EMBEDDED_CONTEXT
})

afterEach(() => {
  delete process.env.PI_ACP_ENABLE_EMBEDDED_CONTEXT
})

async function initializeWithEmbeddedContext(t: TestContext, value?: string) {
  if (value != null) process.env.PI_ACP_ENABLE_EMBEDDED_CONTEXT = value

  const { result: res } = await initializeV1(t)

  assert.ok(res.agentCapabilities)
  assert.ok(res.agentCapabilities.promptCapabilities)
  return res.agentCapabilities.promptCapabilities.embeddedContext
}

test('PI_ACP_ENABLE_EMBEDDED_CONTEXT: defaults embeddedContext to false when undefined', async t => {
  assert.equal(await initializeWithEmbeddedContext(t), false)
})

test("PI_ACP_ENABLE_EMBEDDED_CONTEXT: 'false' keeps embeddedContext disabled", async t => {
  assert.equal(await initializeWithEmbeddedContext(t, 'false'), false)
})

test("PI_ACP_ENABLE_EMBEDDED_CONTEXT: 'true' enables embeddedContext", async t => {
  assert.equal(await initializeWithEmbeddedContext(t, 'true'), true)
})
