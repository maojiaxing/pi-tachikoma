import test from 'node:test'
import assert from 'node:assert/strict'
import { PiAcpAgent } from '../../src/acp/core/agent.ts'
import { FakeAcpClient } from './helpers/fakes.mts'

class FakeSessions {
  readonly session: any
  constructor(session: any) { this.session = session }
  disposeAll() {}
  close() {}
  maybeGet(id: string) { return id === this.session.sessionId ? this.session : undefined }
}

test('idempotency keys reuse the first inserted message and do not run Pi twice', async () => {
  const conn = new FakeAcpClient()
  let promptCount = 0
  const session = {
    sessionId: 'idem-session',
    cwd: process.cwd(),
    async waitForReplay() {},
    async prompt() { promptCount++; return 'end_turn' as const },
    wasCancelRequested() { return false }
  }
  const agent = new PiAcpAgent(conn)
  Object.defineProperty(agent, 'sessions', { value: new FakeSessions(session) })
  const params = { sessionId: session.sessionId, prompt: [{ type: 'text' as const, text: 'hello' }], idempotencyKey: 'retry-1' }

  const [first, retry] = await Promise.all([agent.prompt(params), agent.prompt(params)])
  assert.equal(first.userMessageId, retry.userMessageId)
  assert.equal(promptCount, 1)
  assert.equal(conn.updates.filter(item => item.update.type === 'user_message').length, 1)
  agent.dispose()
})

test('idempotency keys outside the protocol length limits are invalid params', async () => {
  const agent = new PiAcpAgent(new FakeAcpClient())
  await assert.rejects(
    agent.prompt({ sessionId: 's', prompt: [{ type: 'text', text: 'hello' }], idempotencyKey: '' }),
    { code: -32602 }
  )
  agent.dispose()
})

test('closing a session clears cached idempotency keys', async () => {
  const conn = new FakeAcpClient()
  let promptCount = 0
  const session = {
    sessionId: 'idem-close',
    cwd: process.cwd(),
    async waitForReplay() {},
    async prompt() { promptCount++; return 'end_turn' as const },
    wasCancelRequested() { return false }
  }
  const agent = new PiAcpAgent(conn)
  Object.defineProperty(agent, 'sessions', { value: new FakeSessions(session) })
  const params = { sessionId: session.sessionId, prompt: [{ type: 'text' as const, text: 'hello' }], idempotencyKey: 'retry-1' }

  await agent.prompt(params)
  await agent.closeSession({ sessionId: session.sessionId })
  await agent.prompt(params)
  assert.equal(promptCount, 2)
  agent.dispose()
})
