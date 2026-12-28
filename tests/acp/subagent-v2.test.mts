import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { translateUpdate as v1Update } from '../../src/acp/adapters/v1/wire.ts'
import { translateUpdate } from '../../src/acp/adapters/v2/wire.ts'
import { PiAcpAgent } from '../../src/acp/core/agent.ts'
import type { AgentEvent } from '../../src/acp/core/events.ts'
import { FakeAcpClient, FakePiRpcProcess } from './helpers/fakes.mts'

const line = (value: unknown) => JSON.stringify(value) + '\n'
const assistantMsg = (text: string, timestamp = 2) =>
  line({ type: 'message', message: { role: 'assistant', timestamp, content: [{ type: 'text', text }] } })

function writeMeta(file: string, record: Record<string, unknown>): void {
  writeFileSync(file + '.tmp', JSON.stringify(record))
  renameSync(file + '.tmp', file)
}

async function until(check: () => boolean, label: string, timeout = 3000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${label}`)
    await delay(10)
  }
}

function createFixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'acp-v2-subagent-'))
  const worktreeCwd = join(root, 'wt')
  mkdirSync(worktreeCwd, { recursive: true })
  const parentPiId = 'parent-pi-1'
  const parentFile = join(root, `2026-01-01_${parentPiId}.jsonl`)
  writeFileSync(parentFile, line({ type: 'session', id: parentPiId, cwd: root }))

  const childDir = join(root, 'subagents', parentPiId)
  mkdirSync(childDir, { recursive: true })
  const childAgentId = 'abcd1234'
  const childSessionId = 'child-sess-1'
  const childFile = join(childDir, `2026-01-01_${childSessionId}.jsonl`)
  writeFileSync(
    childFile,
    line({ type: 'session', id: childSessionId, cwd: worktreeCwd }) +
      line({ type: 'message', message: { role: 'user', timestamp: 1, content: [{ type: 'text', text: 'inspect repo' }] } })
  )
  const childMetaFile = join(childDir, `agent-${childAgentId}.meta.json`)
  const childOutputFile = join(childDir, `agent-${childAgentId}.output.md`)
  const setChildMeta = (state: string, extra: Record<string, unknown> = {}) => {
    writeMeta(childMetaFile, {
      version: 1,
      id: childAgentId,
      name: 'researcher',
      kind: 'subagent',
      backend: 'in-process',
      definitionName: 'Explorer',
      description: 'Investigate modules',
      model: 'test/reasoner',
      thinkingLevel: 'high',
      tools: ['read'],
      cwd: worktreeCwd,
      depth: 1,
      directory: childDir,
      outputFile: childOutputFile,
      state,
      startedAt: 1,
      foreground: false,
      projectTrusted: true,
      toolCount: 0,
      tokenCount: 0,
      sessionFile: childFile,
      worktree: { path: worktreeCwd, branch: 'wt-branch', repository: root, baseCommit: 'abc', state: 'active' },
      ...extra
    })
  }
  setChildMeta('running')

  const conn = new FakeAcpClient()
  const proc = new FakePiRpcProcess()
  const agent = new PiAcpAgent(conn)
  const session = agent.sessions.getOrCreate('root-acp-1', {
    cwd: root,
    mcpServers: [],
    conn,
    proc: proc as never,
    sessionFile: parentFile
  })
  t.after(() => {
    agent.dispose()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    root,
    worktreeCwd,
    parentFile,
    childDir,
    childAgentId,
    childSessionId,
    childFile,
    childMetaFile,
    childOutputFile,
    setChildMeta,
    conn,
    proc,
    agent,
    session
  }
}

function agentResult(f: ReturnType<typeof createFixture>, status = 'async_launched') {
  return {
    role: 'toolResult', toolName: 'Agent', toolCallId: 'launch', content: [],
    details: { agentId: f.childAgentId, sessionFile: f.childFile, status }
  }
}

test('SendMessage reattaches a finished child at its last offset and clears background on the second finish', async t => {
  const f = createFixture(t)
  appendFileSync(f.childFile, assistantMsg('first'))
  f.setChildMeta('completed')
  f.proc.emit({ type: 'tool_execution_end', toolName: 'Agent', toolCallId: 'launch', result: agentResult(f) })
  await until(() => f.conn.updates.some(u => u.update.type === 'turn_state' && u.update.targetSessionId === f.childSessionId), 'first idle')
  f.conn.updates.length = 0
  f.setChildMeta('running', { runId: 'second' })
  f.proc.emit({ type: 'tool_execution_start', toolName: 'SendMessage', toolCallId: 'send', args: { to: 'researcher', message: 'continue' } })
  f.proc.emit({ type: 'tool_execution_end', toolName: 'SendMessage', toolCallId: 'send', result: { details: { agentId: f.childAgentId, resumed: true } } })
  assert.deepEqual(f.session.backgroundWork(), [{ type: 'subagent', sessionId: f.childSessionId }])
  appendFileSync(f.childFile, assistantMsg('second', 3))
  f.setChildMeta('completed', { runId: 'second' })
  await until(() => f.conn.updates.some(u => u.update.type === 'turn_state' && u.update.background?.length === 0), 'second idle')
  assert.deepEqual(f.conn.updates.flatMap(({ update: u }) => u.type === 'agent_message_chunk' && u.content.type === 'text' ? [u.content.text] : []), ['second'])
  assert.deepEqual(f.session.getSubagentInfo(f.childSessionId)?.state, { state: 'idle', stopReason: 'end_turn' })
})

test('a cancel racing natural completion targets only the requested run and does not rewrite its result', async t => {
  const f = createFixture(t)
  f.setChildMeta('running', { runId: 'first' })
  f.proc.emit({ type: 'tool_execution_end', toolName: 'Agent', toolCallId: 'launch', result: agentResult(f) })
  await f.agent.cancel({ sessionId: f.childSessionId })
  const signal = JSON.parse(readFileSync(join(f.childDir, `agent-${f.childAgentId}.cancel`), 'utf8'))
  assert.equal(signal.runId, 'first')
  f.setChildMeta('completed', { runId: 'first' })
  await until(() => !f.session.backgroundWork().length, 'natural completion')
  assert.deepEqual(f.session.getSubagentInfo(f.childSessionId)?.state, { state: 'idle', stopReason: 'end_turn' })
})

test('a foreground child stopped by its parent reports cancelled, not a tool error', async t => {
  const f = createFixture(t)
  f.setChildMeta('running', { foreground: true })
  f.proc.emit({ type: 'tool_execution_update', toolName: 'Agent', toolCallId: 'launch', partialResult: agentResult(f, 'running') })
  await f.agent.cancel({ sessionId: f.session.sessionId })
  f.setChildMeta('stopped', { foreground: true, cancelledByParent: true })
  await until(() => !f.session.getSubagentInfo(f.childSessionId)?.live, 'cancelled child')
  assert.deepEqual(f.session.getSubagentInfo(f.childSessionId)?.state, { state: 'idle', stopReason: 'cancelled' })
})

test('each full resume replays one child history for Agent plus SendMessage, then closes both replay streams', async t => {
  const f = createFixture(t)
  appendFileSync(f.childFile, assistantMsg('first') + assistantMsg('second', 3))
  f.setChildMeta('completed')
  f.proc.getMessages = async () => ({ messages: [agentResult(f), {
    role: 'toolResult', toolName: 'SendMessage', toolCallId: 'send', content: [], details: { agentId: f.childAgentId, resumed: true }
  }] })
  for (let pass = 0; pass < 2; pass++) {
    f.conn.updates.length = 0
    await f.agent.resumeSession({ sessionId: f.session.sessionId, cwd: f.root, replayFrom: { type: 'start' } })
    const events = f.conn.updates.map(item => item.update)
    assert.equal(events[0]?.type, 'subagent')
    assert.deepEqual(events.flatMap(u => u.type === 'agent_message_chunk' && u.content.type === 'text' ? [u.content.text] : []), ['first', 'second'])
    assert.equal(events.filter(u => u.type === 'subagent' && u.stopReason === 'end_turn').length, 1)
    const result = events.filter(u => u.type === 'session_message' && !u.targetSessionId && u.senderSessionId === f.childSessionId)
    assert.equal(result.length, 1)
    assert.deepEqual(result[0]?.type === 'session_message' && result[0].content, [{ type: 'text', text: 'second' }])
    for (const [i, event] of events.entries()) {
      if (event.type !== 'agent_message_chunk') continue
      const reset = events[i - 1]
      assert.ok(reset?.type === 'agent_message' && reset.messageId === event.messageId)
      assert.deepEqual(reset.content, [])
    }
    assert.deepEqual(events.filter(u => u.type === 'replay_complete').map(u => u.targetSessionId), [f.childSessionId, undefined])
    assert.equal(events.findLast(u => u.targetSessionId === f.childSessionId)?.type, 'replay_complete')
  }
})

test('repeated replay keeps the first answer in history but reports cancellation on the resumed result and launch card', async t => {
  const f = createFixture(t)
  appendFileSync(f.childFile, assistantMsg('previous answer') +
    line({ type: 'message', message: { role: 'user', timestamp: 3, content: 'continue' } }) +
    line({ type: 'message', message: { role: 'assistant', timestamp: 4, content: [], stopReason: 'aborted' } }))
  f.setChildMeta('stopped', { stoppedByUser: true, runId: 'run-2' })
  f.proc.getMessages = async () => ({ messages: [agentResult(f), {
    role: 'toolResult', toolName: 'SendMessage', toolCallId: 'send', details: { agentId: f.childAgentId, resumed: true }
  }] })
  for (let pass = 0; pass < 2; pass++) {
    f.conn.updates.length = 0
    await f.agent.resumeSession({ sessionId: f.session.sessionId, cwd: f.root, replayFrom: { type: 'start' } })
    const events = f.conn.updates.map(item => item.update)
    const results = events.flatMap(u => u.type === 'session_message' && u.senderSessionId === f.childSessionId ? [[u.messageId, u.content]] : [])
    assert.deepEqual(results, ['out', 'in'].map(side => [`pi-acp:sm:result:${f.childAgentId}:run-2:${side}`, [{ type: 'text', text: 'Cancelled' }]]))
    assert.deepEqual(cardContents(f, 'launch').at(-1), agentCard('Cancelled', f.childSessionId))
    assert.ok(events.some(u => u.type === 'tool_call_update' && u.toolCallId === 'launch' && u.status === 'failed'))
    assert.ok(events.some(u => u.type === 'turn_state' && u.targetSessionId === f.childSessionId && u.state === 'idle' && u.stopReason === 'cancelled'))
    assert.deepEqual(events.flatMap(u => u.type === 'agent_message_chunk' && u.content.type === 'text' ? [u.content.text] : []), ['previous answer'])
  }
})

test('SendMessage cannot register a child from untrusted result paths or invalid metadata', async t => {
  const f = createFixture(t)
  const send = { role: 'toolResult', toolName: 'SendMessage', toolCallId: 'send', details: { agentId: f.childAgentId, sessionFile: f.childFile, resumed: true } }
  f.proc.getMessages = async () => ({ messages: [send] })
  rmSync(f.childMetaFile)
  for (const badMeta of [null, { state: 'unknown' }, { directory: f.root }, { sessionFile: f.parentFile }]) {
    if (badMeta) f.setChildMeta('running', badMeta)
    await f.agent.resumeSession({ sessionId: f.session.sessionId, cwd: f.root, replayFrom: { type: 'start' } })
    assert.equal(f.session.getSubagentInfo(f.childSessionId), null)
    assert.equal(f.session.getSubagentInfo(f.childAgentId), null)
    assert.deepEqual(f.session.backgroundWork(), [])
  }
  assert.ok(!f.conn.updates.some(({ update }) => update.type === 'subagent'))
})

test('replaying after live compaction keeps one running child and its original launch card', async t => {
  const f = createFixture(t)
  f.proc.emit({ type: 'tool_execution_end', toolName: 'Agent', toolCallId: 'launch', result: agentResult(f) })
  f.proc.emit({ type: 'auto_compaction_start' })
  f.proc.emit({ type: 'auto_compaction_end', result: { summary: 'earlier work' } })
  f.proc.getMessages = async () => ({ messages: [{
    role: 'toolResult', toolName: 'SendMessage', toolCallId: 'send', details: { agentId: f.childAgentId, resumed: false }
  }] })
  const parent = { sessionId: f.session.sessionId, cwd: f.root }
  await f.agent.resumeSession(parent)
  for (let i = 0; i < 2; i++) {
    f.conn.updates.length = 0
    await f.agent.resumeSession({ ...parent, replayFrom: { type: 'start' } })
    assert.deepEqual(f.session.backgroundWork(), [{ type: 'subagent', sessionId: f.childSessionId }])
    assert.ok(f.conn.updates.some(({ update }) => update.type === 'replay_complete' && update.targetSessionId === f.childSessionId))
  }
  appendFileSync(f.childFile, assistantMsg('done'))
  f.setChildMeta('completed')
  await until(() => !f.session.backgroundWork().length, 'child completion')
  assert.deepEqual(cardContents(f, 'launch'), [agentCard('done', f.childSessionId)])
})

test('resume publishes current background capabilities after history and before the parent snapshot', async t => {
  const f = createFixture(t)
  f.proc.getMessages = async () => ({ messages: [agentResult(f)] })
  for (const replayFrom of [{ type: 'start' }, undefined]) {
    f.conn.updates.length = 0
    await f.agent.resumeSession({ sessionId: f.session.sessionId, cwd: f.root, replayFrom })
    const events = f.conn.updates.map(item => item.update)
    if (replayFrom) assert.equal(events.at(-3)?.type, 'replay_complete')
    else assert.equal(events.length, 2)
    const current = events.at(-2)
    assert.ok(current?.type === 'subagent' && current.state === 'running' && current.capabilities?.cancel)
    assert.deepEqual(events.at(-1), { type: 'turn_state', state: 'idle', background: [{ type: 'subagent', sessionId: f.childSessionId }] })
  }
})

function workflowFixture(t: TestContext) {
  const f = createFixture(t)
  const runId = '11111111-2222-3333-4444-555555555555'
  const runDir = join(f.root, 'workflows', 'parent-pi-1', runId)
  const directory = join(runDir, 'agents')
  mkdirSync(directory, { recursive: true })
  writeMeta(join(runDir, 'run.json'), { state: 'running' })
  const worker = (id: string, sessionId: string, state = 'running') => {
    const sessionFile = join(directory, `time_${sessionId}.jsonl`)
    writeFileSync(sessionFile, line({ type: 'session', id: sessionId, cwd: f.root }) +
      line({ type: 'message', message: { role: 'user', content: `task for ${id}` } }))
    writeMeta(join(directory, `agent-${id}.meta.json`), {
      id, directory, sessionFile, state, outputFile: join(directory, `agent-${id}.output.md`)
    })
  }
  const result = { role: 'toolResult', toolName: 'Workflow', toolCallId: 'wf', details: { runId } }
  const launch = () => f.proc.emit({ type: 'tool_execution_end', toolName: 'Workflow', toolCallId: 'wf', result })
  return { ...f, worker, launch, result, directory, runDir }
}

test('Workflow dispatch pairs have distinct, replay-stable IDs for each agent', async t => {
  const f = workflowFixture(t)
  f.worker('11111111', 'worker-a')
  f.worker('22222222', 'worker-b')
  f.launch()
  const dispatches = () => f.conn.updates.flatMap(({ update }) => update.type === 'session_message' ? [update] : [])
  await until(() => dispatches().length === 4, 'both dispatch pairs')
  const live = dispatches()
  assert.equal(new Set(live.map(u => u.messageId)).size, 4)
  for (const out of live.filter(u => !u.targetSessionId)) {
    const incoming = live.find(u => u.messageId === out.recipientMessageId)
    assert.equal(incoming?.senderMessageId, out.messageId)
    assert.equal(incoming?.targetSessionId, out.recipientSessionId)
  }
  f.conn.updates.length = 0
  f.proc.getMessages = async () => ({ messages: [f.result] })
  await f.agent.resumeSession({ sessionId: f.session.sessionId, cwd: f.root, replayFrom: { type: 'start' } })
  assert.deepEqual(dispatches(), live)
})

test('Workflow publishes one complete background snapshot per change, including A to B handoff', async t => {
  const f = workflowFixture(t)
  const snapshots = () => f.conn.updates.flatMap(({ update: u }) =>
    u.type === 'turn_state' && !u.targetSessionId && u.background ? [u.background] : [])
  f.worker('11111111', 'worker-a')
  f.launch()
  await until(() => f.conn.updates.some(({ update }) => update.type === 'session_message'), 'first worker')
  f.worker('11111111', 'worker-a', 'completed')
  f.worker('22222222', 'worker-b')
  await until(() => f.conn.updates.some(({ update: u }) => u.type === 'subagent' && u.sessionId === 'worker-b'), 'next worker')
  assert.deepEqual(f.session.backgroundWork(), [{ type: 'subagent', sessionId: 'worker-b' }])
  assert.deepEqual(snapshots(), [[{ type: 'subagent', sessionId: 'worker-a' }], f.session.backgroundWork()])
  f.worker('22222222', 'worker-b', 'completed')
  writeMeta(join(f.runDir, 'run.json'), { state: 'completed' })
  await until(() => snapshots().at(-1)?.length === 0, 'last worker finished')
  assert.equal(snapshots().length, 3)
})

test('Workflow waits for a stable session ID and retires missing agents when the run fails', async t => {
  const f = workflowFixture(t)
  const { runDir, directory } = f
  const metaFile = join(directory, 'agent-abcd1234.meta.json')
  const info = { id: 'abcd1234', directory, outputFile: join(directory, 'agent-abcd1234.output.md') }
  writeMeta(metaFile, { ...info, state: 'starting' })
  f.launch()
  assert.deepEqual(f.session.backgroundWork(), [])
  writeMeta(metaFile, { ...info, state: 'running', sessionFile: join(directory, 'time_worker.jsonl') })
  await until(() => f.session.getSubagentInfo('worker')?.live === true, 'real child session')
  rmSync(metaFile)
  writeMeta(join(runDir, 'run.json'), { state: 'failed' })
  await until(() => f.conn.updates.some(u => u.update.type === 'turn_state' && u.update.background?.length === 0), 'workflow cleanup')
  assert.ok(!f.conn.updates.some(u => u.update.type === 'subagent' && u.update.sessionId === info.id))
  assert.equal(f.session.getSubagentInfo('worker')?.live, false)
  assert.deepEqual(f.session.backgroundWork(), [])
})

function cardContents(f: ReturnType<typeof createFixture>, toolCallId: string) {
  return f.conn.updates.flatMap(({ update }) => {
    const wire = translateUpdate(update)
    return wire?.sessionUpdate === 'tool_call_update' && wire.toolCallId === toolCallId && wire.content !== undefined ? [wire.content] : []
  })
}

const agentCard = (text: string, sessionId: string) => [
  { type: 'content', content: { type: 'text', text } }, { type: 'session', sessionId }
]

test('v2 Agent card replacements keep the latest background SendMessage result on replay', async t => {
  const f = createFixture(t)
  const launchResult = (text: string) => ({
    role: 'toolResult', toolName: 'Agent', toolCallId: 'launch', content: [{ type: 'text', text }],
    details: { agentId: f.childAgentId, sessionFile: f.childFile, status: 'completed' }
  })

  appendFileSync(f.childFile, assistantMsg('first'))
  f.setChildMeta('completed', { foreground: true, runId: 'run-1' })
  f.proc.emit({ type: 'tool_execution_end', toolName: 'Agent', toolCallId: 'launch', result: launchResult('first') })
  await until(() => JSON.stringify(cardContents(f, 'launch').at(-1)) === JSON.stringify(agentCard('first', f.childSessionId)), 'first Agent card')

  appendFileSync(f.childFile, assistantMsg('second', 3))
  f.setChildMeta('completed', { foreground: false, runId: 'run-2' })
  f.proc.emit({ type: 'tool_execution_end', toolName: 'SendMessage', toolCallId: 'send', result: { details: { agentId: f.childAgentId, resumed: true } } })
  await until(() => JSON.stringify(cardContents(f, 'launch').at(-1)) === JSON.stringify(agentCard('second', f.childSessionId)), 'live resumed Agent card')
  assert.deepEqual(cardContents(f, 'launch').at(-1), agentCard('second', f.childSessionId))

  f.proc.getMessages = async () => ({ messages: [launchResult('first'), {
    role: 'toolResult', toolName: 'SendMessage', toolCallId: 'send', details: { agentId: f.childAgentId, resumed: true }
  }] })
  for (let pass = 0; pass < 2; pass++) {
    f.conn.updates.length = 0
    await f.agent.resumeSession({ sessionId: f.session.sessionId, cwd: f.root, replayFrom: { type: 'start' } })
    assert.deepEqual(cardContents(f, 'launch'), [agentCard('first', f.childSessionId), agentCard('second', f.childSessionId)])
    assert.deepEqual(cardContents(f, 'launch').at(-1), agentCard('second', f.childSessionId))
    assert.deepEqual(
      f.conn.updates.flatMap(({ update }) => update.type === 'session_message' && update.senderSessionId === f.childSessionId
        ? [update.content] : []),
      [[{ type: 'text', text: 'second' }], [{ type: 'text', text: 'second' }]]
    )
  }
})

test('v2 Agent card replacements keep the body and declared session together live and on replay', async t => {
  const f = createFixture(t)
  const call = { toolName: 'Agent', toolCallId: 'launch' }
  // Legacy results resolve the actual session ID from metadata, not the agent ID.
  const result = (status: string, text: string) => ({
    ...call, role: 'toolResult', details: { agentId: f.childAgentId, status }, content: [{ type: 'text', text }]
  })
  f.setChildMeta('running', { foreground: undefined })
  f.proc.emit({ type: 'tool_execution_update', ...call, partialResult: result('running', 'working') })
  const done = result('completed', 'done')
  f.setChildMeta('completed', { foreground: undefined })
  f.proc.emit({ type: 'tool_execution_end', ...call, result: done })
  await until(() => f.conn.updates.some(({ update }) => update.type === 'tool_call_update' && update.status === 'completed'), 'Agent result')
  assert.deepEqual(cardContents(f, call.toolCallId), [agentCard('working', f.childSessionId), agentCard('done', f.childSessionId)])

  f.conn.updates.length = 0
  f.proc.getMessages = async () => ({ messages: [done] })
  await f.agent.resumeSession({ sessionId: f.session.sessionId, cwd: f.root, replayFrom: { type: 'start' } })
  assert.deepEqual(cardContents(f, call.toolCallId), [agentCard('done', f.childSessionId)])
})

for (const initial of ['missing', 'starting']) {
  test(`a late child session ID links the launch card and output with ${initial} metadata at launch`, async t => {
    const f = createFixture(t)
    if (initial === 'missing') rmSync(f.childMetaFile)
    else f.setChildMeta('starting', { sessionFile: undefined })
    f.proc.emit({
      type: 'tool_execution_end', toolName: 'Agent', toolCallId: 'launch',
      result: { content: [{ type: 'text', text: 'launched' }], details: { agentId: f.childAgentId, status: 'async_launched' } }
    })
    await until(() => cardContents(f, 'launch').length === 1, 'launch card')
    f.setChildMeta('running')
    appendFileSync(f.childFile, assistantMsg('late output'))
    await until(() => f.conn.updates.some(({ update }) => update.type === 'agent_message_chunk' &&
      update.targetSessionId === f.childSessionId && update.content.type === 'text' && update.content.text === 'late output'), 'late child output')
    assert.deepEqual(cardContents(f, 'launch'), [agentCard('launched', f.childAgentId), agentCard('launched', f.childSessionId)])
  })
}

test('emits full subagent_update fields, session_message pairs, targetSessionId routing, and background: [] on completion', async t => {
  const f = createFixture(t)
  const callId = 'call-bg-1'

  f.proc.emit({ type: 'tool_execution_start', toolCallId: callId, toolName: 'Agent', args: { prompt: 'inspect repo', name: 'researcher' } })
  f.proc.emit({
    type: 'tool_execution_end',
    toolCallId: callId,
    toolName: 'Agent',
    result: {
      content: [{ type: 'text', text: 'running in background' }],
      details: {
        status: 'async_launched',
        agentId: f.childAgentId,
        name: 'researcher',
        agentType: 'Explorer',
        description: 'Investigate modules',
        prompt: 'inspect repo',
        sessionFile: f.childFile,
        outputFile: f.childOutputFile
      }
    }
  })

  await until(() => f.conn.updates.some(u => u.update.type === 'subagent' && u.update.sessionId === f.childSessionId), 'initial subagent_update')

  const updates = () => f.conn.updates.map(u => u.update)
  const firstDeclIdx = updates().findIndex(u => u.type === 'subagent' && u.sessionId === f.childSessionId)
  const firstToolEndIdx = updates().findIndex(u => u.type === 'tool_call_update' && u.toolCallId === callId && u.status === 'completed')
  assert.ok(firstDeclIdx >= 0 && firstDeclIdx < firstToolEndIdx, 'subagent declaration must precede tool_call_update referencing child')

  const decl = updates()[firstDeclIdx]!
  assert.equal(decl.type, 'subagent')
  assert.equal(decl.title, 'researcher')
  assert.equal(decl.description, 'Investigate modules')
  assert.equal(decl.cwd, f.worktreeCwd)
  assert.deepEqual(decl.capabilities, { cancel: {} })
  assert.equal(decl.state, 'running')
  assert.equal((decl._meta as Record<string, unknown>)?.agentId, f.childAgentId)
  assert.deepEqual(f.session.backgroundWork(), [{ type: 'subagent', sessionId: f.childSessionId }])

  // Outgoing + incoming session_message for dispatch prompt.
  const dispatchOut = updates().find(u => u.type === 'session_message' && u.senderSessionId === 'root-acp-1' && u.recipientSessionId === f.childSessionId && !u.targetSessionId)
  const dispatchIn = updates().find(u => u.type === 'session_message' && u.senderSessionId === 'root-acp-1' && u.recipientSessionId === f.childSessionId && u.targetSessionId === f.childSessionId)
  assert.ok(dispatchOut && dispatchIn)
  assert.equal(dispatchOut.type === 'session_message' && dispatchOut.recipientMessageId, dispatchIn.type === 'session_message' && dispatchIn.messageId)
  assert.equal(dispatchIn.type === 'session_message' && dispatchIn.senderMessageId, dispatchOut.type === 'session_message' && dispatchOut.messageId)

  // Follow-up SendMessage mirrors another pair.
  f.proc.emit({ type: 'tool_execution_start', toolCallId: 'sm-1', toolName: 'SendMessage', args: { to: f.childAgentId, message: 'focus on tests' } })
  f.proc.emit({ type: 'tool_execution_end', toolCallId: 'sm-1', toolName: 'SendMessage', result: { content: [{ type: 'text', text: 'delivered' }], details: { agentId: f.childAgentId, name: 'researcher', resumed: false } } })
  await until(() => updates().some(u => u.type === 'session_message' && u.messageId === 'pi-acp:sm:send:sm-1:in'), 'SendMessage pair')

  // Child message routes with targetSessionId = childSessionId.
  appendFileSync(f.childFile, assistantMsg('found 3 modules'))
  await until(() => updates().some(u => u.type === 'agent_message_chunk' && u.targetSessionId === f.childSessionId), 'child message chunk')

  // Finish child and verify result session_message + empty background array.
  f.setChildMeta('completed')
  await until(() => updates().some(u => u.type === 'turn_state' && u.state === 'idle' && Array.isArray(u.background) && u.background.length === 0), 'background cleared')

  const resultOut = updates().find(u => u.type === 'session_message' && u.senderSessionId === f.childSessionId && u.recipientSessionId === 'root-acp-1' && u.targetSessionId === f.childSessionId)
  const resultIn = updates().find(u => u.type === 'session_message' && u.senderSessionId === f.childSessionId && u.recipientSessionId === 'root-acp-1' && !u.targetSessionId)
  assert.ok(resultOut && resultIn)

  // Once background was reported, subsequent session/status still includes background: [].
  const rootStatus = await f.agent.sessionStatus({ sessionId: 'root-acp-1' })
  assert.deepEqual(rootStatus, { status: 'open', state: { state: 'idle', background: [] } })
})

test('subagent RPCs: cancel, read-only status/options, and explicit rejection of restricted mutations', async t => {
  const f = createFixture(t)
  const dir = mkdtempSync(join(tmpdir(), 'acp-v2-catalog-'))
  const fakePi = join(dir, 'fake-pi')
  writeFileSync(fakePi, '#!/usr/bin/env node\nconsole.log("provider  model  context  max-out  thinking  images")\nconsole.log("test  reasoner  1000  100  yes  yes")\n')
  chmodSync(fakePi, 0o755)
  const prevPiCmd = process.env.PI_ACP_PI_COMMAND
  process.env.PI_ACP_PI_COMMAND = fakePi
  t.after(() => {
    if (prevPiCmd === undefined) delete process.env.PI_ACP_PI_COMMAND
    else process.env.PI_ACP_PI_COMMAND = prevPiCmd
    rmSync(dir, { recursive: true, force: true })
  })

  f.proc.emit({
    type: 'tool_execution_end',
    toolCallId: 'call-1',
    toolName: 'Agent',
    result: { content: [{ type: 'text', text: 'launched' }], details: { status: 'async_launched', agentId: f.childAgentId, sessionFile: f.childFile, outputFile: f.childOutputFile } }
  })
  await until(() => f.session.getSubagentInfo(f.childSessionId) !== null, 'child registered')

  // Read-only session/status returns open + running while live.
  assert.deepEqual(await f.agent.sessionStatus({ sessionId: f.childSessionId }), {
    status: 'open',
    state: { state: 'running' }
  })

  // Read-only session/options returns child's effective model & thinking level.
  const options = await f.agent.sessionOptions({ cwd: f.worktreeCwd, sessionId: f.childSessionId })
  assert.equal(options.configOptions.find(o => o.configId === 'model')?.currentValue, 'test/reasoner')
  assert.equal(options.configOptions.find(o => o.configId === 'thought_level')?.currentValue, 'high')
  await assert.rejects(f.agent.sessionOptions({ cwd: f.root, sessionId: f.childSessionId }), { code: -32602 })

  // Restricted mutation methods are explicitly rejected with Invalid params (not -32002 not found).
  await assert.rejects(f.agent.prompt({ sessionId: f.childSessionId, prompt: [{ type: 'text', text: 'hi' }] }), { code: -32602 })
  await assert.rejects(f.agent.setSessionConfigOption({ sessionId: f.childSessionId, configId: 'model', value: 'test/reasoner' }), { code: -32602 })
  await assert.rejects(f.agent.setSessionTitle({ sessionId: f.childSessionId, title: 'nope' }), { code: -32602 })
  await assert.rejects(f.agent.forkSession({ sessionId: f.childSessionId, cwd: f.worktreeCwd }), { code: -32602 })
  await assert.rejects(f.agent.closeSession({ sessionId: f.childSessionId }), { code: -32602 })
  await assert.rejects(f.agent.resumeSession({ sessionId: f.childSessionId, cwd: f.worktreeCwd }), { code: -32602 })
  await assert.rejects(f.agent.deleteSession({ sessionId: f.childSessionId }), { code: -32602 })

  // session/cancel writes the cancel signal file and transitions to cancelled when metadata updates.
  await f.agent.cancel({ sessionId: f.childSessionId })
  const cancelFile = join(f.childDir, `agent-${f.childAgentId}.cancel`)
  assert.equal(existsSync(cancelFile), true)
  f.setChildMeta('stopped', { stoppedByUser: true })

  await until(
    () => f.conn.updates.some(u => u.update.type === 'subagent' && u.update.sessionId === f.childSessionId && u.update.state === 'idle' && u.update.stopReason === 'cancelled'),
    'cancelled subagent_update'
  )
  const cancelledSubagent = f.conn.updates.map(u => u.update).findLast(u => u.type === 'subagent' && u.sessionId === f.childSessionId)
  assert.ok(cancelledSubagent && cancelledSubagent.type === 'subagent')
  assert.deepEqual(cancelledSubagent.capabilities, {})
  assert.deepEqual(await f.agent.sessionStatus({ sessionId: f.childSessionId }), {
    status: 'saved',
    state: { state: 'idle', stopReason: 'cancelled' }
  })
})

test('nested grandchild subagent and workflow subagent emit subagent_update on direct parent sessionId', async t => {
  const f = createFixture(t)
  f.proc.emit({
    type: 'tool_execution_end',
    toolCallId: 'call-parent',
    toolName: 'Agent',
    result: { content: [{ type: 'text', text: 'launched' }], details: { status: 'async_launched', agentId: f.childAgentId, sessionFile: f.childFile, outputFile: f.childOutputFile } }
  })
  await until(() => f.session.getSubagentInfo(f.childSessionId) !== null, 'child registered')

  // Create grandchild under subagents/<childSessionId>/
  const grandDir = join(f.childDir, 'subagents', f.childSessionId)
  mkdirSync(grandDir, { recursive: true })
  const grandAgentId = '11223344'
  const grandSessionId = 'grand-sess-1'
  const grandFile = join(grandDir, `2026-01-01_${grandSessionId}.jsonl`)
  writeFileSync(
    grandFile,
    line({ type: 'session', id: grandSessionId, cwd: f.worktreeCwd }) +
      line({ type: 'message', message: { role: 'user', timestamp: 1, content: [{ type: 'text', text: 'grand task' }] } }) +
      assistantMsg('grand answer', 2)
  )
  writeMeta(join(grandDir, `agent-${grandAgentId}.meta.json`), {
    version: 1,
    id: grandAgentId,
    name: 'grand-worker',
    kind: 'subagent',
    backend: 'in-process',
    definitionName: 'Generalist',
    description: 'Nested step',
    model: 'test/model',
    thinkingLevel: 'medium',
    tools: [],
    cwd: f.worktreeCwd,
    depth: 2,
    directory: grandDir,
    outputFile: join(grandDir, `agent-${grandAgentId}.output.md`),
    state: 'completed',
    startedAt: 1,
    foreground: true,
    projectTrusted: true,
    toolCount: 0,
    tokenCount: 0,
    sessionFile: grandFile
  })

  await until(
    () => f.conn.updates.some(u => u.update.type === 'subagent' && u.update.sessionId === grandSessionId),
    'grandchild subagent_update'
  )
  const grandDecl = f.conn.updates.map(u => u.update).find(u => u.type === 'subagent' && u.sessionId === grandSessionId)!
  assert.equal(grandDecl.targetSessionId, f.childSessionId, 'grandchild must be declared on its direct parent sessionId')
  await until(
    () => f.conn.updates.some(u => u.update.type === 'agent_message_chunk' && u.update.targetSessionId === grandSessionId),
    'grandchild assistant message'
  )

  // The Agent result may arrive after the grandchild has already been discovered on disk.
  appendFileSync(f.childFile, line({ type: 'message', message: {
    role: 'toolResult', toolName: 'Agent', toolCallId: 'nested', content: [{ type: 'text', text: 'grand answer' }],
    details: { agentId: grandAgentId, status: 'completed' }
  } }))
  await until(() => cardContents(f, 'nested').length > 0, 'nested Agent card')
  assert.deepEqual(cardContents(f, 'nested'), [agentCard('grand answer', grandSessionId)])
  const nested = f.conn.updates.find(({ update }) => update.type === 'tool_call_update' && update.toolCallId === 'nested')!.update
  assert.equal(nested.targetSessionId, f.childSessionId)
  assert.deepEqual(v1Update(nested)?._meta, nested._meta)

  // Workflow subagent under workflows/<parentPiId>/<runId>/agents/
  const runId = '11111111-2222-3333-4444-555555555555'
  const wfRunDir = join(f.root, 'workflows', 'parent-pi-1', runId)
  const wfAgentsDir = join(wfRunDir, 'agents')
  mkdirSync(wfAgentsDir, { recursive: true })
  writeFileSync(join(wfRunDir, 'run.json'), JSON.stringify({ version: 1, id: runId, state: 'running' }))
  const wfAgentId = '55667788'
  const wfSessionId = 'wf-sess-1'
  const wfFile = join(wfAgentsDir, `2026-01-01_${wfSessionId}.jsonl`)
  writeFileSync(
    wfFile,
    line({ type: 'session', id: wfSessionId, cwd: f.root }) + assistantMsg('workflow step done', 3)
  )
  writeMeta(join(wfAgentsDir, `agent-${wfAgentId}.meta.json`), {
    version: 1,
    id: wfAgentId,
    name: 'wf-step',
    kind: 'workflow-agent',
    backend: 'in-process',
    definitionName: 'Generalist',
    description: 'Audit file',
    model: 'test/model',
    thinkingLevel: 'medium',
    tools: [],
    cwd: f.root,
    depth: 1,
    directory: wfAgentsDir,
    outputFile: join(wfAgentsDir, `agent-${wfAgentId}.output.md`),
    state: 'completed',
    startedAt: 1,
    foreground: false,
    projectTrusted: true,
    toolCount: 0,
    tokenCount: 0,
    sessionFile: wfFile
  })

  f.proc.emit({
    type: 'tool_execution_end',
    toolCallId: 'call-wf',
    toolName: 'Workflow',
    result: { content: [{ type: 'text', text: '{}' }], details: { status: 'async_launched', runId, workflowName: 'audit', transcriptDir: wfRunDir } }
  })

  await until(
    () => f.conn.updates.some(u => u.update.type === 'subagent' && u.update.sessionId === wfSessionId),
    'workflow subagent declaration'
  )
  await until(
    () => f.conn.updates.some(u => u.update.type === 'agent_message_chunk' && u.update.targetSessionId === wfSessionId),
    'workflow subagent message'
  )

  f.proc.getMessages = async () => ({ messages: [
    { ...agentResult(f), toolCallId: 'call-parent' },
    { role: 'toolResult', toolName: 'Workflow', toolCallId: 'call-wf', details: { runId } }
  ] })
  for (let pass = 0; pass < 2; pass++) {
    f.conn.updates.length = 0
    await f.agent.resumeSession({ sessionId: f.session.sessionId, cwd: f.root, replayFrom: { type: 'start' } })
    const events = f.conn.updates.map(item => item.update)
    const finished = events.filter(u => u.type === 'replay_complete').map(u => u.targetSessionId)
    assert.deepEqual(finished, [f.childSessionId, grandSessionId, wfSessionId, undefined])
    assert.deepEqual(cardContents(f, 'nested'), [agentCard('grand answer', grandSessionId)])
    assert.equal(events.filter(u => u.type === 'agent_message_chunk' && u.targetSessionId === grandSessionId).length, 1)
  }
})

test('v2 wire connection routes child updates to child sessionId while v1 keeps root sessionId + _meta', async t => {
  const { buildV2App } = await import('../../src/acp/adapters/v2/connection.ts')
  const { buildV1App } = await import('../../src/acp/adapters/v1/connection.ts')
  const { agentProtocolRouter } = await import('@agentclientprotocol/sdk/experimental/v2/unstable')
  const { ndJsonStream } = await import('@agentclientprotocol/sdk/unstable')

  async function openRouter(version: 1 | 2) {
    let agent: PiAcpAgent | undefined
    const input = new TransformStream<Uint8Array>()
    const output = new TransformStream<Uint8Array>()
    const router = agentProtocolRouter()
      .withV1(buildV1App(a => { agent = a }))
      .withV2(buildV2App(a => { agent = a }))
      .connect(ndJsonStream(output.writable, input.readable))
    const writer = input.writable.getWriter()
    const reader = output.readable.getReader()
    const received: Array<Record<string, unknown>> = []
    const decoder = new TextDecoder()
    const encoder = new TextEncoder()
    let buffered = ''
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffered += decoder.decode(value, { stream: true })
        let idx: number
        while ((idx = buffered.indexOf('\n')) >= 0) {
          const raw = buffered.slice(0, idx)
          buffered = buffered.slice(idx + 1)
          if (raw.trim()) received.push(JSON.parse(raw) as Record<string, unknown>)
        }
      }
    })()
    t.after(() => { agent?.dispose(); void writer.close().catch(() => {}); void reader.cancel().catch(() => {}); void router.closed })
    const initParams = version === 2
      ? { protocolVersion: 2, info: { name: 'test', version: '1' }, capabilities: {} }
      : { protocolVersion: 1, clientCapabilities: {} }
    await writer.write(encoder.encode(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams })}\n`))
    await until(() => received.some(m => m.id === 1), `v${version} init`)
    assert.ok(agent)
    return {
      conn: (agent as unknown as { conn: { sessionUpdate: (p: { sessionId: string; update: AgentEvent }) => Promise<void> } }).conn,
      received
    }
  }

  const v2 = await openRouter(2)
  await v2.conn.sessionUpdate({
    sessionId: 'root-1',
    update: {
      type: 'agent_message_chunk',
      messageId: 'm1',
      content: { type: 'text', text: 'hello from child' },
      targetSessionId: 'child-1',
      _meta: { parentToolCallId: 'call-1', subagent: { parentToolCallId: 'call-1', agentId: 'abcd1234', sessionId: 'child-1' } }
    }
  })
  await until(() => v2.received.some(m => m.method === 'session/update'), 'v2 notification')
  const v2Notif = v2.received.find(m => m.method === 'session/update') as { params: { sessionId: string; update: Record<string, unknown> } }
  assert.equal(v2Notif.params.sessionId, 'child-1')
  assert.equal('targetSessionId' in v2Notif.params.update, false)

  const v1 = await openRouter(1)
  await v1.conn.sessionUpdate({
    sessionId: 'root-1',
    update: {
      type: 'agent_message_chunk',
      messageId: 'm1',
      content: { type: 'text', text: 'hello from child' },
      targetSessionId: 'child-1',
      _meta: { parentToolCallId: 'call-1', subagent: { parentToolCallId: 'call-1', agentId: 'abcd1234', sessionId: 'child-1' } }
    }
  })
  await until(() => v1.received.some(m => m.method === 'session/update'), 'v1 notification')
  const v1Notif = v1.received.find(m => m.method === 'session/update') as { params: { sessionId: string; update: Record<string, unknown> } }
  assert.equal(v1Notif.params.sessionId, 'root-1')
  assert.equal((v1Notif.params.update._meta as Record<string, unknown>)?.parentToolCallId, 'call-1')
})
