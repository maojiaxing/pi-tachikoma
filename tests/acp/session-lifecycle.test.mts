import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContentBlock, SessionUpdate } from '@agentclientprotocol/sdk/experimental/v2/unstable'
import { AgentError, type McpServer } from '../../src/acp/core/contracts.ts'
import { initializeV1 } from './helpers/initialize-v1.mts'
import { PiAcpAgent } from '../../src/acp/core/agent.ts'
import { translateUpdate as v1Update } from '../../src/acp/adapters/v1/wire.ts'
import { translateUpdate as v2Update } from '../../src/acp/adapters/v2/wire.ts'
import { SessionStore } from '../../src/acp/core/session-store.ts'
import { PiRpcProcess } from '../../src/pi-rpc/process.ts'
import { FakeAcpClient, FakePiRpcProcess } from './helpers/fakes.mts'

class LifecycleProcess extends FakePiRpcProcess {
  failConfiguration = false
  historyReads = 0
  fileAtDispose = false

  readonly file: string

  constructor(file: string) {
    super()
    this.file = file
  }

  override async getState() {
    if (this.failConfiguration) throw new Error('configuration failed')
    return { thinkingLevel: 'medium', model: { provider: 'test', id: 'model' } }
  }

  override async getMessages() {
    this.historyReads++
    return { messages: [{ role: 'user', timestamp: 123, content: [{ type: 'text', text: 'historic prompt' }] }] }
  }

  override async abort() {
    await new Promise<void>(() => {})
  }

  override dispose() {
    this.fileAtDispose = existsSync(this.file)
    super.dispose()
  }
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'pi-acp-lifecycle-'))
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR
  process.env.PI_CODING_AGENT_DIR = root
  const file = join(root, 'session.jsonl')
  writeFileSync(file, JSON.stringify({ type: 'session', id: 'lifecycle', cwd: root }) + '\n')
  const store = new SessionStore(join(root, 'map.json'))
  store.upsert({ sessionId: 'lifecycle', cwd: root, sessionFile: file })
  const conn = new FakeAcpClient()
  const agent = new PiAcpAgent(conn)
  Object.defineProperty(agent, 'store', { value: store })
  const processes: LifecycleProcess[] = []
  const calls: Parameters<typeof PiRpcProcess.spawn>[0][] = []
  const spawn = t.mock.method(PiRpcProcess, 'spawn', async (opts: Parameters<typeof PiRpcProcess.spawn>[0]) => {
    calls.push(opts)
    const proc = new LifecycleProcess(file)
    processes.push(proc)
    return proc as unknown as PiRpcProcess
  })
  t.after(() => {
    agent.dispose()
    spawn.mock.restore()
    rmSync(root, { recursive: true, force: true })
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir
  })
  return { root, file, store, conn, agent, processes, calls }
}

test('lifecycle capabilities advertise resume and close', async t => {
  const { result } = await initializeV1(t)
  assert.deepEqual(result.agentCapabilities?.sessionCapabilities?.resume, {})
  assert.deepEqual(result.agentCapabilities?.sessionCapabilities?.close, {})
})

test('resume restores with requested cwd/MCP and configuration without history or startup notifications', async t => {
  const { agent, root, file, store, calls, processes, conn } = fixture(t)
  const cwd = join(root, 'other')
  mkdirSync(cwd)
  const mcpServers: McpServer[] = [{ name: 'test-server', command: 'echo', args: [], env: [] }]
  const response = await agent.resumeSession({ sessionId: 'lifecycle', cwd, mcpServers })
  assert.equal(response.modes?.currentModeId, 'medium')
  assert.equal(response.configOptions?.find(option => option.configId === 'model')?.currentValue, 'test/model')
  assert.equal(calls[0]?.cwd, cwd)
  assert.equal(calls[0]?.sessionPath, file)
  assert.deepEqual(calls[0]?.mcpInjection?.serverNames, ['test-server'])
  assert.equal(store.get('lifecycle')?.cwd, cwd)
  assert.equal(processes[0]?.historyReads, 1)
  assert.deepEqual(conn.updates, [
    { sessionId: 'lifecycle', update: { type: 'turn_state', state: 'idle' } }
  ])
  assert.equal('models' in response, false)
  await agent.resumeSession({ sessionId: 'lifecycle', cwd, mcpServers })
  assert.equal(calls.length, 1)
  assert.equal(processes[0]?.historyReads, 1)
  assert.equal(conn.updates.length, 2)
})

test('live resume rejects cwd/MCP changes without closing or replacing the process', async t => {
  const { agent, root, calls, processes } = fixture(t)
  await agent.resumeSession({ sessionId: 'lifecycle', cwd: root })
  await assert.rejects(agent.resumeSession({ sessionId: 'lifecycle', cwd: join(root, 'other') }), { code: -32602 })
  await assert.rejects(
    agent.resumeSession({
      sessionId: 'lifecycle',
      cwd: root,
      mcpServers: [{ name: 'changed', command: 'echo', args: [], env: [] }]
    }),
    (err: unknown) => err instanceof AgentError && err.code === -32602
  )
  assert.equal(calls.length, 1)
  assert.equal(processes[0]?.disposeCount, 0)
})

test('resume validates cwd and unknown IDs without spawning', async t => {
  const { agent, root, calls } = fixture(t)
  await assert.rejects(agent.resumeSession({ sessionId: 'lifecycle', cwd: 'relative' }), { code: -32602 })
  await assert.rejects(agent.resumeSession({ sessionId: 'missing-lifecycle', cwd: root }), { code: -32602 })
  assert.equal(calls.length, 0)
})

test('failed resume configuration closes only a newly restored process and preserves persistence', async t => {
  const { agent, root, file, processes, store } = fixture(t)
  const first = agent.resumeSession({ sessionId: 'lifecycle', cwd: root })
  processes[0]!.failConfiguration = true
  await assert.rejects(first, /configuration failed/)
  assert.equal(processes[0]?.disposeCount, 1)
  assert.equal(existsSync(file), true)
  assert.ok(store.get('lifecycle'))
  await agent.resumeSession({ sessionId: 'lifecycle', cwd: root })
  processes[1]!.failConfiguration = true
  await assert.rejects(agent.resumeSession({ sessionId: 'lifecycle', cwd: root }), /configuration failed/)
  assert.equal(processes[1]?.disposeCount, 0)
})

test(
  'close cancels active and queued turns without waiting for a hung abort, and retains history',
  { timeout: 2000 },
  async t => {
    const { agent, root, file, store, processes, calls } = fixture(t)
    await agent.resumeSession({ sessionId: 'lifecycle', cwd: root })
    const first = agent.prompt({ sessionId: 'lifecycle', prompt: [{ type: 'text', text: 'first' }] })
    const queued = agent.prompt({ sessionId: 'lifecycle', prompt: [{ type: 'text', text: 'queued' }] })
    await agent.closeSession({ sessionId: 'lifecycle' })
    assert.equal((await first).stopReason, 'cancelled')
    assert.equal((await queued).stopReason, 'cancelled')
    assert.equal(processes[0]?.disposeCount, 1)
    assert.ok(store.get('lifecycle'))
    assert.equal(existsSync(file), true)
    await agent.closeSession({ sessionId: 'lifecycle' })
    await agent.closeSession({ sessionId: 'unknown-lifecycle' })
    assert.equal(calls.length, 1)
    await agent.resumeSession({ sessionId: 'lifecycle', cwd: root })
    assert.equal(calls.length, 2)
  }
)

test(
  'delete disposes before unlinking persistence without waiting for a hung abort and is idempotent',
  { timeout: 2000 },
  async t => {
    const { agent, root, file, store, processes } = fixture(t)
    await agent.resumeSession({ sessionId: 'lifecycle', cwd: root })
    assert.deepEqual(await agent.deleteSession({ sessionId: 'lifecycle' }), {})
    assert.equal(processes[0]?.disposeCount, 1)
    assert.equal(processes[0]?.fileAtDispose, true)
    assert.equal(existsSync(file), false)
    assert.equal(store.get('lifecycle'), null)
    assert.deepEqual(await agent.deleteSession({ sessionId: 'lifecycle' }), {})
  }
)

test('delete reports unlink failure and keeps mapping for retry after closing process', async t => {
  const { agent, root, file, store, processes } = fixture(t)
  await agent.resumeSession({ sessionId: 'lifecycle', cwd: root })
  rmSync(file)
  mkdirSync(file)
  await assert.rejects(agent.deleteSession({ sessionId: 'lifecycle' }), /Failed to delete session/)
  assert.equal(processes[0]?.disposeCount, 1)
  assert.ok(store.get('lifecycle'))
  rmSync(file, { recursive: true })
  assert.deepEqual(await agent.deleteSession({ sessionId: 'lifecycle' }), {})
  assert.equal(store.get('lifecycle'), null)
})

test('v2 resume replays only from start, then marks replay complete and reports state', async t => {
  const { agent, root, conn } = fixture(t)
  await agent.resumeSession({ sessionId: 'lifecycle', cwd: root, replayFrom: { type: 'start' } })
  const updates = conn.updates.map(item => item.update.type)
  assert.deepEqual(updates, ['user_message', 'user_message_chunk', 'replay_complete', 'turn_state'])
  assert.deepEqual(conn.updates.at(-1)?.update, { type: 'turn_state', state: 'idle' })
  await assert.rejects(agent.resumeSession({ sessionId: 'lifecycle', cwd: root, replayFrom: { type: 'cursor' } }), { code: -32602 })
})

// Keep the client's transcript across both passes, including the initial live turn.
function transcript(conn: FakeAcpClient) {
  const messages = new Map<string, string>()
  for (const { sessionId, update } of conn.updates) {
    const event = v2Update(update)
    if (!event || !('messageId' in event)) continue
    const key = (update.targetSessionId ?? sessionId) + '/' + event.messageId
    if (SessionUpdate.isUserMessage(event) || SessionUpdate.isAgentMessage(event) || SessionUpdate.isAgentThought(event)) {
      if (event.content !== undefined) messages.set(key, (event.content ?? []).filter(ContentBlock.isText).map(b => b.text).join(''))
    } else if (SessionUpdate.isUserMessageChunk(event) || SessionUpdate.isAgentMessageChunk(event) || SessionUpdate.isAgentThoughtChunk(event)) {
      if (ContentBlock.isText(event.content)) messages.set(key, (messages.get(key) ?? '') + event.content.text)
    }
  }
  return messages
}

for (const first of ['replay', 'live']) {
  test(`v2 start replay replaces retained parent messages after ${first}`, async t => {
    const { agent, root, conn, processes } = fixture(t)
    const parent = { sessionId: 'lifecycle', cwd: root }
    const replay = { ...parent, replayFrom: { type: 'start' } }
    const prompt = [{ type: 'text' as const, text: 'question' }]
    const user = { role: 'user', timestamp: 10, content: prompt }
    const assistant = { role: 'assistant', timestamp: 11, content: [
      { type: 'thinking', thinking: 'reasoning' }, { type: 'text', text: 'hello' }
    ] }
    const messages = first === 'live' ? [] : [user, assistant]
    t.mock.method(LifecycleProcess.prototype, 'getMessages', async () => ({ messages }))
    if (first === 'live') {
      await agent.resumeSession(parent)
      const proc = processes[0]!
      const pending = agent.prompt({ sessionId: parent.sessionId, prompt })
      await new Promise(resolve => setImmediate(resolve))
      for (const message of [user, assistant]) {
        proc.emit({ type: 'message_start', message })
        proc.emit({ type: 'message_end', message })
        messages.push(message)
      }
      proc.emit({ type: 'agent_settled' })
      const result = await pending
      const echoes = conn.updates.flatMap(({ update }) => update.type === 'user_message' ? [update.messageId] : [])
      assert.deepEqual(echoes, [result.userMessageId])
    } else {
      await agent.resumeSession(replay)
    }
    const before = transcript(conn)
    assert.deepEqual([...before.values()].sort(), ['hello', 'question', 'reasoning'])
    await agent.resumeSession(replay)
    assert.deepEqual(transcript(conn), before)
  })
}

test('cold resume tracks saved Agents for SendMessage without streaming old child output', async t => {
  const { agent, root, conn, processes } = fixture(t)
  const directory = join(root, 'subagents', 'lifecycle')
  mkdirSync(directory, { recursive: true })
  const sessionFile = join(directory, 'time_child.jsonl')
  const details = { agentId: 'abcd1234', status: 'completed', sessionFile }
  const old = JSON.stringify({ type: 'session', id: 'child', cwd: root }) + '\n' + JSON.stringify({ type: 'message', message: { role: 'assistant', timestamp: 1, content: [{ type: 'text', text: 'old' }] } }) + '\n'
  writeFileSync(sessionFile, old)
  t.mock.method(LifecycleProcess.prototype, 'getMessages', async () => ({ messages: [{ role: 'toolResult', toolName: 'Agent', toolCallId: 'launch', details }] }))
  await agent.resumeSession({ sessionId: 'lifecycle', cwd: root })
  assert.deepEqual(conn.updates.map(({ update }) => update.type), ['turn_state'])
  writeFileSync(sessionFile, old + JSON.stringify({ type: 'message', message: { role: 'assistant', timestamp: 2, content: [{ type: 'text', text: 'new' }] } }) + '\n')
  processes[0]!.emit({ type: 'tool_execution_end', toolName: 'SendMessage', toolCallId: 'send', result: { details: { agentId: details.agentId, resumed: true } } })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(await agent.sessionStatus({ sessionId: 'child' }), { status: 'open', state: { state: 'running' } })
  assert.deepEqual(conn.updates.flatMap(({ update: u }) => u.type === 'agent_message_chunk' && u.content.type === 'text' ? [u.content.text] : []), ['new'])
})

for (const mode of ['resume', 'load', 'replay']) {
  test(`a removed background Agent stays historical on ${mode}`, async t => {
    const { agent, root, conn } = fixture(t)
    const parent = { sessionId: 'lifecycle', cwd: root }
    const directory = join(root, 'subagents', parent.sessionId)
    mkdirSync(directory, { recursive: true })
    const sessionFile = join(directory, 'time_child.jsonl')
    const details = { agentId: 'abcd1234', status: 'async_launched', sessionFile }
    const answer = { role: 'assistant', content: [{ type: 'text', text: 'saved answer' }] }
    writeFileSync(sessionFile, JSON.stringify({ type: 'session', id: 'child', cwd: root }) + '\n' + JSON.stringify({ type: 'message', message: answer }) + '\n')
    t.mock.method(LifecycleProcess.prototype, 'getMessages', async () => ({ messages: [
      { role: 'toolResult', toolName: 'Agent', toolCallId: 'launch', details }
    ] }))
    const intervals = t.mock.method(globalThis, 'setInterval')
    if (mode === 'load') await agent.loadSession(parent)
    else await agent.resumeSession({ ...parent, replayFrom: mode === 'replay' ? { type: 'start' } : undefined })

    const child = { sessionId: 'child' }
    assert.deepEqual(await agent.sessionStatus(child), { status: 'saved', state: { state: 'idle' } })
    assert.equal(agent.sessions.get(parent.sessionId).getSubagentInfo(child.sessionId)?.canCancel, false)
    assert.deepEqual((await agent.sessionStatus(parent)).state?.background ?? [], [])
    const events = conn.updates.map(({ update }) => update)
    const declarations = events.filter(u => u.type === 'subagent')
    assert.deepEqual(declarations.map(u => [u.state, u.capabilities]), mode === 'resume' ? [] : [['idle', {}]])
    assert.deepEqual(events.flatMap(u => u.type === 'agent_message_chunk' && u.content.type === 'text' ? [u.content.text] : []), mode === 'resume' ? [] : ['saved answer'])
    assert.equal(intervals.mock.callCount(), 0)
    await agent.cancel(child)
    assert.equal(existsSync(join(directory, 'agent-abcd1234.cancel')), false)
  })
}

for (const mode of ['reload', 'resume', 'replay', 'summary-only', 'implicit']) {
  test(`compacted ${mode} restores a saved child and follows the next SendMessage run`, async t => {
    const { agent, root, conn, processes } = fixture(t)
    const parent = { sessionId: 'lifecycle', cwd: root }
    const directory = join(root, 'subagents', parent.sessionId)
    mkdirSync(directory, { recursive: true })
    const agentId = 'abcd1234'
    const sessionFile = join(directory, 'time_child.jsonl')
    const line = (value: unknown) => JSON.stringify(value) + '\n'
    const answer = (text: string) => line({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text }] } })
    writeFileSync(sessionFile, line({ type: 'session', id: 'child', cwd: root }) + answer('old'))
    const meta = (state: string, runId: string) => writeFileSync(join(directory, `agent-${agentId}.meta.json`), JSON.stringify({
      id: agentId, directory, sessionFile, outputFile: join(directory, `agent-${agentId}.output.md`), state, runId, foreground: false
    }))
    meta('completed', 'old-run')
    const send = { role: 'toolResult', toolName: 'SendMessage', details: { agentId, resumed: true } }
    const references = mode === 'summary-only' ? [] : [{ ...send, toolCallId: 'one' }, { ...send, toolCallId: 'two' }]
    t.mock.method(LifecycleProcess.prototype, 'getMessages', async () => ({ messages: [
      { role: 'compactionSummary', summary: 'earlier work' }, ...references
    ] }))
    if (mode === 'implicit') {
      await agent.setSessionMode({ sessionId: parent.sessionId, modeId: 'medium' })
    } else if (mode === 'reload') {
      await agent.resumeSession(parent)
      conn.updates.length = 0
      await agent.loadSession(parent)
      assert.equal(processes[0]!.disposeCount, 1)
    } else {
      await agent.resumeSession({ ...parent, replayFrom: mode === 'replay' ? { type: 'start' } : undefined })
    }
    const child = { sessionId: 'child' }
    assert.deepEqual(await agent.sessionStatus(child), { status: 'saved', state: { state: 'idle', stopReason: 'end_turn' } })
    const texts = () => conn.updates.flatMap(({ update: u }) => u.type === 'agent_message_chunk' && u.content.type === 'text' ? [u.content.text] : [])
    const replay = mode === 'reload' || mode === 'replay'
    assert.deepEqual(texts(), replay ? ['old'] : [])
    const cards = conn.updates.flatMap(({ update }) => update.type === 'tool_call_update' ? [update.toolCallId] : [])
    assert.deepEqual(cards, replay ? ['one', 'two'] : [])
    if (mode === 'replay') assert.ok(conn.updates.some(({ update }) => update.type === 'replay_complete' && update.targetSessionId === 'child'))
    conn.updates.length = 0
    meta('running', 'new-run')
    appendFileSync(sessionFile, answer('new')) // The child can write before SendMessage returns.
    processes.at(-1)!.emit({ type: 'tool_execution_end', toolName: 'SendMessage', toolCallId: 'three', result: send })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(texts(), ['new'])
    assert.deepEqual(await agent.sessionStatus(child), { status: 'open', state: { state: 'running' } })
    assert.deepEqual(agent.sessions.get(parent.sessionId).backgroundWork(), [{ type: 'subagent', sessionId: 'child' }])
    await agent.cancel(child)
    assert.equal(JSON.parse(readFileSync(join(directory, `agent-${agentId}.cancel`), 'utf8')).runId, 'new-run')
  })
}

test('session status and saved title do not restore a Pi process', async t => {
  const { agent, root, file, calls, conn } = fixture(t)
  assert.deepEqual(await agent.sessionStatus({ sessionId: 'lifecycle' }), { status: 'saved' })
  assert.deepEqual(await agent.setSessionTitle({ sessionId: 'lifecycle', title: '  saved title  ' }), { title: 'saved title' })
  assert.equal(calls.length, 0)
  const { readPiSessionTitle } = await import('../../src/acp/core/pi-sessions.ts')
  assert.equal(readPiSessionTitle(file), 'saved title')
  assert.deepEqual(await agent.sessionStatus({ sessionId: 'lifecycle' }), { status: 'saved' })
  await agent.resumeSession({ sessionId: 'lifecycle', cwd: root })
  assert.deepEqual(await agent.sessionStatus({ sessionId: 'lifecycle' }), { status: 'open', state: { state: 'idle' } })
  assert.deepEqual(await agent.setSessionTitle({ sessionId: 'lifecycle', title: 'active title' }), { title: 'active title' })
  assert.ok(conn.updates.some(item => item.update.type === 'session_info_update' && item.update.title === 'active title'))
  assert.equal(calls.length, 1)
  await assert.rejects(agent.sessionStatus({ sessionId: 'missing' }), { code: -32002 })
})

test('load replays message IDs, thoughts, and failed tool status consistently', async t => {
  const { agent, root, conn } = fixture(t)
  t.mock.method(LifecycleProcess.prototype, 'getMessages', async () => ({
    messages: [
      { role: 'user', timestamp: 10, content: [{ type: 'text', text: 'question' }] },
      {
        role: 'assistant',
        timestamp: 11,
        content: [
          { type: 'thinking', thinking: 'reasoning' },
          { type: 'text', text: 'answer' }
        ]
      },
      {
        role: 'toolResult',
        toolName: 'bash',
        toolCallId: 'failed-tool',
        isError: true,
        content: [{ type: 'text', text: 'failed' }]
      }
    ]
  }))
  await agent.loadSession({ sessionId: 'lifecycle', cwd: root, mcpServers: [] })
  const messages = conn.updates.map(u => v1Update(u.update)).filter(u =>
    u?.sessionUpdate === 'user_message_chunk' || u?.sessionUpdate === 'agent_message_chunk' || u?.sessionUpdate === 'agent_thought_chunk'
  )
  assert.deepEqual(
    messages.map(u => [u.sessionUpdate, u.messageId]),
    [
      ['user_message_chunk', 'pi-acp:user:10:1'],
      ['agent_thought_chunk', 'pi-acp:assistant:11:1:thought'],
      ['agent_message_chunk', 'pi-acp:assistant:11:1']
    ]
  )
  const calls = conn.updates
    .map(u => u.update)
    .filter(u => u.type === 'tool_call' || u.type === 'tool_call_update')
  assert.deepEqual(
    calls.map(u => u.status),
    ['failed', 'failed']
  )
})
