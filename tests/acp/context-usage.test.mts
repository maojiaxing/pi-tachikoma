import test from 'node:test'
import assert from 'node:assert/strict'
import { PiAcpAgent } from '../../src/acp/core/agent.ts'
import { PiAcpSession } from '../../src/acp/core/session.ts'
import { SESSION_STATS_TIMEOUT_MS } from '../../src/pi-rpc/process.ts'
import { FakeAcpClient, FakePiRpcProcess } from './helpers/fakes.mts'

class FakeSessions {

  readonly session: any

  constructor(session: any) { this.session = session }

  async create() {
    return this.session
  }

  maybeGet(sessionId: string) {
    if (sessionId !== this.session.sessionId) return undefined
    return this.session
  }

  get(sessionId: string) {
    if (sessionId !== this.session.sessionId) {
      throw new Error(`Unknown sessionId: ${sessionId}`)
    }
    return this.session
  }
}

/** Let the `setTimeout(..., 0)` continuations scheduled after session/new or session/load run. */
async function drainScheduledWork(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

function makeSession(proc: FakePiRpcProcess, conn: FakeAcpClient): PiAcpSession {
  return new PiAcpSession({
    sessionId: 's1',
    cwd: process.cwd(),
    mcpServers: [],
    proc: proc as any,
    conn,
    fileCommands: []
  })
}

test('PiAcpSession: context usage request specifies the auxiliary timeout', async () => {
  const conn = new FakeAcpClient()
  const proc = new FakePiRpcProcess()
  let requestedTimeout: number | undefined
  proc.getSessionStats = async (timeoutMs?: number) => {
    requestedTimeout = timeoutMs
    return { contextUsage: { tokens: 100, contextWindow: 100_000 } }
  }

  await makeSession(proc, conn).publishContextUsage()

  assert.equal(requestedTimeout, SESSION_STATS_TIMEOUT_MS)
  assert.deepEqual(conn.updates, [
    { sessionId: 's1', update: { type: 'usage_update', used: 100, size: 100_000 } }
  ])
})

test('PiAcpAgent: newSession publishes context usage only after the response is returned', async () => {
  const conn = new FakeAcpClient()
  const proc = new FakePiRpcProcess()
  proc.sessionStats = { contextUsage: { tokens: 1_234, contextWindow: 100_000 } }
  proc.getState = async () => ({ thinkingLevel: 'medium' })
  const session = makeSession(proc, conn)

  const agent = new PiAcpAgent(conn)
  ;(agent as any).sessions = new FakeSessions(session) as any

  const result = await agent.newSession({ cwd: process.cwd(), mcpServers: [] } as any)
  assert.equal(result.sessionId, 's1')
  assert.equal(
    conn.updates.some(u => u.update.type === 'usage_update'),
    false
  )

  await drainScheduledWork()

  assert.deepEqual(
    conn.updates.filter(u => u.update.type === 'usage_update'),
    [{ sessionId: 's1', update: { type: 'usage_update', used: 1_234, size: 100_000 } }]
  )
})

test('PiAcpAgent: newSession tolerates a failing get_session_stats', async () => {
  const conn = new FakeAcpClient()
  const proc = new FakePiRpcProcess()
  proc.sessionStatsError = new Error('pi get_session_stats failed: unsupported')
  proc.getState = async () => ({ thinkingLevel: 'medium' })
  const session = makeSession(proc, conn)

  const agent = new PiAcpAgent(conn)
  ;(agent as any).sessions = new FakeSessions(session) as any

  const result = await agent.newSession({ cwd: process.cwd(), mcpServers: [] } as any)
  assert.equal(result.sessionId, 's1')

  await drainScheduledWork()

  assert.equal(
    conn.updates.some(u => u.update.type === 'usage_update'),
    false
  )
})

test('PiAcpAgent: switching the model config option refreshes context usage', async () => {
  const conn = new FakeAcpClient()
  const proc = new FakePiRpcProcess()
  const state: { thinkingLevel: string; model: { provider: string; id: string } } = {
    thinkingLevel: 'medium',
    model: { provider: 'test', id: 'alpha' }
  }
  proc.getAvailableModels = async () => ({
    models: [
      { provider: 'test', id: 'alpha', name: 'Alpha' },
      { provider: 'test', id: 'beta', name: 'Beta' }
    ]
  })
  proc.getState = async () => state
  ;(proc as any).setModel = async (provider: string, modelId: string) => {
    state.model = { provider, id: modelId }
    proc.sessionStats = { contextUsage: { tokens: 500, contextWindow: modelId === 'beta' ? 200_000 : 100_000 } }
  }
  proc.sessionStats = { contextUsage: { tokens: 500, contextWindow: 100_000 } }

  const session = makeSession(proc, conn)
  const agent = new PiAcpAgent(conn)
  ;(agent as any).sessions = new FakeSessions(session) as any

  await agent.setSessionConfigOption({ sessionId: 's1', configId: 'model', value: 'test/beta' } as any)

  assert.deepEqual(
    conn.updates.map(u => u.update.type),
    ['current_mode_update', 'config_option_update', 'usage_update']
  )
  assert.deepEqual(conn.updates.at(-1), {
    sessionId: 's1',
    update: { type: 'usage_update', used: 500, size: 200_000 }
  })
})

test('PiAcpAgent: model config option refreshes context usage', async () => {
  const conn = new FakeAcpClient()
  const proc = new FakePiRpcProcess()
  const state: { thinkingLevel: string; model: { provider: string; id: string } } = {
    thinkingLevel: 'medium',
    model: { provider: 'test', id: 'alpha' }
  }
  proc.getAvailableModels = async () => ({
    models: [
      { provider: 'test', id: 'alpha', name: 'Alpha' },
      { provider: 'test', id: 'beta', name: 'Beta' }
    ]
  })
  proc.getState = async () => state
  ;(proc as any).setModel = async (provider: string, modelId: string) => {
    state.model = { provider, id: modelId }
    proc.sessionStats = { contextUsage: { tokens: 700, contextWindow: modelId === 'beta' ? 200_000 : 100_000 } }
  }
  proc.sessionStats = { contextUsage: { tokens: 700, contextWindow: 100_000 } }

  const session = makeSession(proc, conn)
  const agent = new PiAcpAgent(conn)
  ;(agent as any).sessions = new FakeSessions(session) as any

  await agent.setSessionConfigOption({ sessionId: 's1', configId: 'model', value: 'test/beta' })

  assert.equal(proc.getSessionStatsCount, 1)
  assert.deepEqual(
    conn.updates.map(u => u.update.type),
    ['current_mode_update', 'config_option_update', 'usage_update']
  )
  assert.deepEqual(conn.updates.at(-1), {
    sessionId: 's1',
    update: { type: 'usage_update', used: 700, size: 200_000 }
  })
})

test('PiAcpAgent: switching the thinking level does not publish context usage', async () => {
  const conn = new FakeAcpClient()
  const proc = new FakePiRpcProcess()
  const state: { thinkingLevel: string; model: { provider: string; id: string } } = {
    thinkingLevel: 'medium',
    model: { provider: 'test', id: 'alpha' }
  }
  proc.getState = async () => state
  ;(proc as any).setThinkingLevel = async (level: string) => {
    state.thinkingLevel = level
  }
  proc.sessionStats = { contextUsage: { tokens: 500, contextWindow: 100_000 } }

  const session = makeSession(proc, conn)
  const agent = new PiAcpAgent(conn)
  ;(agent as any).sessions = new FakeSessions(session) as any

  await agent.setSessionConfigOption({ sessionId: 's1', configId: 'thought_level', value: 'high' } as any)

  assert.equal(proc.getSessionStatsCount, 0)
  assert.equal(
    conn.updates.some(u => u.update.type === 'usage_update'),
    false
  )
})
