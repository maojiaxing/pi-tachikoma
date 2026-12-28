import test from 'node:test'
import assert from 'node:assert/strict'
import { PiAcpAgent } from '../../src/acp/core/agent.ts'
import { PiAcpSession } from '../../src/acp/core/session.ts'
import { FakeAcpClient, FakePiRpcProcess } from './helpers/fakes.mts'

function fixture() {
  const proc = new FakePiRpcProcess()
  const conn = new FakeAcpClient()
  const session = new PiAcpSession({
    sessionId: 's1',
    cwd: process.cwd(),
    mcpServers: [],
    proc: proc as never,
    conn
  })
  return { session, conn, proc }
}

test('live chunks group by assistant message and match replay identifiers', async () => {
  const { session, conn, proc } = fixture()
  const messages = [
    { role: 'assistant', timestamp: 42, content: [] },
    { role: 'assistant', timestamp: 42, content: [] }
  ]
  const turn = session.prompt('work')
  for (const message of messages) {
    proc.emit({ type: 'message_start', message })
    proc.emit({ type: 'message_update', message, assistantMessageEvent: { type: 'thinking_delta', delta: 'thought' } })
    proc.emit({ type: 'message_update', message, assistantMessageEvent: { type: 'text_delta', delta: 'hello' } })
    proc.emit({ type: 'message_update', message, assistantMessageEvent: { type: 'text_delta', delta: ' world' } })
    proc.emit({ type: 'message_end', message })
  }
  await Promise.resolve()
  proc.emit({ type: 'agent_settled' })
  await turn
  const ids = conn.updates.flatMap(({ update }) =>
    update.type === 'agent_message_chunk' ? [update.messageId] : []
  )
  assert.deepEqual(ids, [
    'pi-acp:assistant:42:1',
    'pi-acp:assistant:42:1',
    'pi-acp:assistant:42:2',
    'pi-acp:assistant:42:2'
  ])
  const replay = fixture()
  assert.deepEqual(
    messages.map(message => replay.session.messageIdForReplay(message)),
    [ids[0], ids[2]]
  )
  const thoughtIds = conn.updates.flatMap(({ update }) =>
    update.type === 'agent_thought_chunk' ? [update.messageId] : []
  )
  assert.deepEqual(thoughtIds, ['pi-acp:assistant:42:1:thought', 'pi-acp:assistant:42:2:thought'])
  session.dispose()
  replay.session.dispose()
})

test('identical queued prompts at the same timestamp keep separate live and replay IDs', async t => {
  const conn = new FakeAcpClient()
  const proc = new FakePiRpcProcess()
  const agent = new PiAcpAgent(conn)
  t.after(() => agent.dispose())
  const session = agent.sessions.getOrCreate('s1', { cwd: process.cwd(), mcpServers: [], conn, proc: proc as never })
  const prompt = [{ type: 'text' as const, text: 'again' }]
  const user = { role: 'user', timestamp: 42, content: prompt }
  const previous = { ...user, content: 'different' }
  session.seedMessageIds([previous])
  const send = () => agent.prompt({ sessionId: 's1', prompt })
  const pending = [send(), send()]
  const ids: string[] = []
  for (const turn of pending) {
    await new Promise(resolve => setImmediate(resolve))
    proc.emit({ type: 'message_start', message: user })
    proc.emit({ type: 'message_end', message: user })
    proc.emit({ type: 'agent_settled' })
    ids.push((await turn).userMessageId)
  }
  assert.notEqual(ids[0], ids[1])
  assert.deepEqual(conn.updates.flatMap(({ update }) => update.type === 'user_message' ? [update.messageId] : []), ids)
  session.seedMessageIds([])
  assert.deepEqual([previous, user, user].map(m => session.messageIdForReplay(m)), ['pi-acp:user:42:1', ...ids])
})

test('resumed history seeds collision counters without replaying chunks', () => {
  const { session, conn } = fixture()
  session.seedMessageIds([
    { role: 'assistant', timestamp: 42 },
    { role: 'assistant', timestamp: 42 }
  ])
  assert.equal(session.messageIdForReplay({ role: 'assistant', timestamp: 42 }), 'pi-acp:assistant:42:3')
  assert.equal(conn.updates.length, 0)
  session.dispose()
})
