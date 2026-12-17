import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { PiAcpAgent } from '../../src/acp/core/agent.ts'
import { FakeAcpClient, FakePiRpcProcess } from './helpers/fakes.mts'

function fixture(t: TestContext) {
  const conn = new FakeAcpClient()
  const proc = new FakePiRpcProcess()
  const agent = new PiAcpAgent(conn)
  agent.sessions.getOrCreate('s1', { cwd: process.cwd(), mcpServers: [], conn, proc: proc as never })
  t.after(() => agent.dispose())
  return { agent, conn, proc }
}

test('PiAcpAgent: /steering is handled locally within the prompt turn', async t => {
  const { agent, conn, proc } = fixture(t)
  proc.getState = async () => ({ steeringMode: 'one-at-a-time' })
  const prompt = [{ type: 'text' as const, text: '/steering' }]
  const res = await agent.prompt({ sessionId: 's1', prompt })
  assert.ok(res.userMessageId)
  assert.equal(res.stopReason, 'end_turn')
  assert.equal(proc.prompts.length, 0)
  const events = conn.updates.map(u => u.update)
  assert.deepEqual(events[0], { type: 'turn_state', state: 'running' })
  assert.deepEqual(events[1], { type: 'user_message', messageId: res.userMessageId, content: prompt })
  const reply = events[2]
  assert.ok(reply.type === 'agent_message_chunk' && reply.content.type === 'text')
  assert.match(reply.content.text, /Steering mode: one-at-a-time/)
  assert.deepEqual(events[3], { type: 'turn_state', state: 'idle', stopReason: 'end_turn' })
})

test('PiAcpAgent: /name updates both Pi and the session display name', async t => {
  const { agent, conn, proc } = fixture(t)
  const rename = t.mock.method(proc, 'setSessionName')
  const res = await agent.prompt({ sessionId: 's1', prompt: [{ type: 'text', text: '/name My Session' }] })
  assert.equal(res.stopReason, 'end_turn')
  assert.ok(res.userMessageId)
  assert.equal(proc.prompts.length, 0)
  assert.deepEqual(rename.mock.calls.map(call => call.arguments), [['My Session']])
  const events = conn.updates.map(u => u.update)
  const info = events.find(u => u.type === 'session_info_update')
  assert.equal(info?.title, 'My Session')
  const reply = events.find(u => u.type === 'agent_message_chunk')
  assert.ok(reply?.content.type === 'text')
  assert.match(reply.content.text, /Session name set: My Session/)
})
