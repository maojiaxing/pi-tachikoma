import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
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
