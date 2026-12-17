import test from 'node:test'
import assert from 'node:assert/strict'
import {
  piMessagesList,
  piModelsList,
  piStateAutoCompactionEnabled,
  piStateDeliveryMode,
  piStateMessageCount,
  piStateSessionFile,
  piStateSessionId
} from '../../src/pi-rpc/views.ts'

test('pi state views pass valid fields through', () => {
  const state = {
    sessionId: 's1',
    sessionFile: '/tmp/s.jsonl',
    messageCount: 3,
    autoCompactionEnabled: true,
    steeringMode: 'all',
    followUpMode: 'one-at-a-time'
  }
  assert.equal(piStateSessionId(state), 's1')
  assert.equal(piStateSessionFile(state), '/tmp/s.jsonl')
  assert.equal(piStateMessageCount(state), 3)
  assert.equal(piStateAutoCompactionEnabled(state), true)
  assert.equal(piStateDeliveryMode(state, 'steeringMode'), 'all')
  assert.equal(piStateDeliveryMode(state, 'followUpMode'), 'one-at-a-time')
})

test('pi state views read malformed input as absent, not junk', () => {
  for (const junk of [null, undefined, 42, 'x', [], { sessionId: 7, sessionFile: {}, messageCount: '3' }]) {
    assert.equal(piStateSessionId(junk), null)
    assert.equal(piStateSessionFile(junk), null)
    assert.equal(piStateMessageCount(junk), 0)
    assert.equal(piStateAutoCompactionEnabled(junk), false)
    assert.equal(piStateDeliveryMode(junk, 'steeringMode'), '')
  }
  // Non-string delivery modes keep the legacy String() coercion.
  assert.equal(piStateDeliveryMode({ steeringMode: 5 }, 'steeringMode'), '5')
})

test('list views return arrays only', () => {
  assert.deepEqual(piMessagesList({ messages: [{ role: 'user' }] }), [{ role: 'user' }])
  assert.deepEqual(piMessagesList({ messages: 'nope' }), [])
  assert.deepEqual(piMessagesList(null), [])
  assert.deepEqual(piModelsList({ models: [{ id: 'm' }] }), [{ id: 'm' }])
  assert.deepEqual(piModelsList({ models: {} }), [])
  assert.deepEqual(piModelsList(undefined), [])
})
