import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { PiAcpSession } from '../../src/acp/core/session.ts'
import type { AgentEvent } from '../../src/acp/core/events.ts'
import { FakeAcpClient, FakePiRpcProcess } from './helpers/fakes.mts'

const parentId = 'parent-session'
const agentId = 'abcd1234'
const childSessionId = 'child-session'

const line = (value: unknown) => JSON.stringify(value) + '\n'

const childAssistant = (text: string, thought: string, timestamp: number) =>
  line({
    type: 'message',
    message: {
      role: 'assistant',
      timestamp,
      content: [
        { type: 'thinking', thinking: thought },
        { type: 'text', text }
      ]
    }
  })

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'subagent-session-'))
  const parentFile = join(root, 'parent.jsonl')
  writeFileSync(parentFile, line({ type: 'session', id: parentId, cwd: root }))

  const directory = join(root, 'subagents', parentId)
  mkdirSync(directory, { recursive: true })
  const childFile = join(directory, `2026-01-01T00-00-00_${childSessionId}.jsonl`)
  writeFileSync(
    childFile,
    line({ type: 'session', id: childSessionId, cwd: root }) +
      line({ type: 'message', message: { role: 'user', timestamp: 1, content: [{ type: 'text', text: 'child task' }] } })
  )

  const metaFile = join(directory, `agent-${agentId}.meta.json`)
  const outputFile = join(directory, `agent-${agentId}.output.md`)
  const meta = (state: string, foreground: boolean) => {
    writeFileSync(
      metaFile + '.tmp',
      JSON.stringify({
        version: 1,
        id: agentId,
        name: 'worker',
        kind: 'subagent',
        backend: 'in-process',
        definitionName: 'Generalist',
        description: 'test subagent',
        model: 'test/model',
        thinkingLevel: 'medium',
        tools: [],
        cwd: root,
        depth: 1,
        directory,
        outputFile,
        state,
        startedAt: 1,
        foreground,
        projectTrusted: true,
        toolCount: 0,
        tokenCount: 0,
        sessionFile: childFile
      })
    )
    renameSync(metaFile + '.tmp', metaFile)
  }
  meta('running', true)

  const conn = new FakeAcpClient()
  const proc = new FakePiRpcProcess()
  const session = new PiAcpSession({
    sessionId: 's1',
    cwd: root,
    mcpServers: [],
    proc: proc as never,
    conn,
    sessionFile: parentFile
  })
  t.after(() => {
    session.dispose()
    rmSync(root, { recursive: true, force: true })
  })

  const details = (status: string) => ({ agentId, sessionFile: childFile, outputFile, status })
  const updates = () => conn.updates.map(item => item.update)
  const scopedTo = (callId: string) => (event: AgentEvent) => event._meta?.parentToolCallId === callId
  return { root, parentFile, directory, childFile, metaFile, outputFile, conn, proc, session, meta, details, updates, scopedTo }
}

async function until(check: () => boolean, label: string, timeout = 3000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${label}`)
    await delay(10)
  }
}

type ToolUpdate = Extract<AgentEvent, { type: 'tool_call_update' }>
type IdleTurnState = Extract<AgentEvent, { type: 'turn_state'; state: 'idle' }>

const parentTerminal = (callId: string) => (event: AgentEvent): event is ToolUpdate =>
  event.type === 'tool_call_update' &&
  event.toolCallId === callId &&
  event.status === 'completed' &&
  event._meta?.parentToolCallId === undefined

const outputText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value) ?? String(value))

test('foreground Agent call streams scoped thought and assistant before one parent terminal update', async t => {
  const f = fixture(t)
  const callId = 'call-fg'
  const scope = { parentToolCallId: callId, subagent: { parentToolCallId: callId, agentId, sessionId: childSessionId } }
  const parentMeta = { subagent: { agentId, sessionId: childSessionId } }

  f.proc.emit({ type: 'tool_execution_start', toolCallId: callId, toolName: 'Agent', args: { prompt: 'inspect' } })
  f.proc.emit({
    type: 'tool_execution_update',
    toolCallId: callId,
    toolName: 'Agent',
    partialResult: { content: [{ type: 'text', text: 'working' }], details: f.details('running') }
  })
  await until(() => f.updates().some(event => event.type === 'tool_call_content_chunk' && event.toolCallId === callId), 'foreground update')

  // Native v2 declaration arrives once the child result details are known.
  await until(() => f.updates().some(event => event.type === 'subagent' && event.sessionId === childSessionId), 'native subagent declaration')
  const declared = f.updates().find(event => event.type === 'subagent' && event.sessionId === childSessionId)
  assert.equal(declared?.type === 'subagent' && declared.state, 'running')

  appendFileSync(f.childFile, childAssistant('foreground answer', 'foreground thought', 2))
  await until(() => {
    const events = f.updates()
    return (
      events.some(event => event.type === 'agent_thought_chunk' && f.scopedTo(callId)(event)) &&
      events.some(event => event.type === 'agent_message_chunk' && f.scopedTo(callId)(event))
    )
  }, 'scoped foreground assistant and thought')

  f.meta('completed', true)
  f.proc.emit({
    type: 'tool_execution_end',
    toolCallId: callId,
    toolName: 'Agent',
    result: { content: [{ type: 'text', text: 'foreground answer' }], details: f.details('completed') }
  })
  await until(
    () => f.updates().some(event => parentTerminal(callId)(event)) && f.updates().some(event => event.type === 'turn_state' && event.state === 'idle' && f.scopedTo(callId)(event)),
    'foreground parent terminal and scoped idle'
  )

  const events = f.updates()
  const thought = events.find(event => event.type === 'agent_thought_chunk' && f.scopedTo(callId)(event))
  const message = events.find(event => event.type === 'agent_message_chunk' && f.scopedTo(callId)(event))
  const terminals = events.filter(parentTerminal(callId))
  const terminal = terminals[0]

  assert.ok(thought && message && terminal)
  assert.deepEqual(thought._meta, scope)
  assert.deepEqual(message._meta, scope)
  assert.ok(events.indexOf(thought) < events.indexOf(terminal), 'scoped thought must precede parent terminal')
  assert.ok(events.indexOf(message) < events.indexOf(terminal), 'scoped assistant must precede parent terminal')
  assert.equal(terminals.length, 1, 'foreground parent terminal must not be duplicated')
  assert.deepEqual(terminal._meta, parentMeta)
  assert.equal(terminal.rawOutput && outputText(terminal.rawOutput).includes('foreground answer'), true)
  assert.equal(
    events.some(event => f.scopedTo(callId)(event) && (event.type === 'tool_call' || event.type === 'tool_call_update' || event.type === 'tool_call_content_chunk')),
    false,
    'child has no tool events'
  )
})

test('background Agent completion emits a root terminal with child output, scoped idle, cleared background, and stays silent after dispose', async t => {
  const f = fixture(t)
  const callId = 'call-bg'
  const scope = { parentToolCallId: callId, subagent: { parentToolCallId: callId, agentId, sessionId: childSessionId } }
  const parentMeta = { subagent: { agentId, sessionId: childSessionId } }
  f.meta('running', false)

  f.proc.emit({ type: 'agent_start' })
  f.proc.emit({ type: 'tool_execution_start', toolCallId: callId, toolName: 'Agent', args: { prompt: 'background work' } })
  f.proc.emit({
    type: 'tool_execution_end',
    toolCallId: callId,
    toolName: 'Agent',
    result: {
      content: [{
        type: 'text',
        text: `Agent "worker" (${agentId}) is running in the background. Its result arrives as a message when it finishes; do not poll or guess it, and do not launch a replacement for it. Address it as "${agentId}" in SendMessage or TaskStop.`
      }],
      details: f.details('async_launched')
    }
  })
  await until(() => f.session.backgroundWork().length === 1, 'background registration')

  f.proc.emit({ type: 'agent_end' })
  appendFileSync(f.childFile, childAssistant('background finished', 'background thought', 2))
  f.meta('completed', false)

  await until(
    () => f.updates().some(event => event.type === 'turn_state' && event.state === 'idle' && Array.isArray(event.background) && event.background.length === 0),
    'background completion'
  )

  const events = f.updates()
  const scopedIdle = events.find((event): event is IdleTurnState =>
    event.type === 'turn_state' && event.state === 'idle' && f.scopedTo(callId)(event)
  )
  assert.ok(scopedIdle)
  assert.deepEqual(scopedIdle._meta, scope)
  assert.equal(scopedIdle.stopReason, 'end_turn')

  // Native v2 child state snapshot mirrors the final state before the parent card converges.
  const nativeFinish = f.updates().filter(event => event.type === 'subagent' && event.sessionId === childSessionId)
  const finalDeclaration = nativeFinish[nativeFinish.length - 1]
  assert.ok(finalDeclaration && finalDeclaration.type === 'subagent' && finalDeclaration.state === 'idle' && finalDeclaration.stopReason === 'end_turn')

  const thought = events.find(event => event.type === 'agent_thought_chunk' && f.scopedTo(callId)(event))
  const message = events.find(event => event.type === 'agent_message_chunk' && f.scopedTo(callId)(event))
  assert.ok(thought && message)
  assert.deepEqual(thought._meta, scope)
  assert.deepEqual(message._meta, scope)

  const roots = events.filter(parentTerminal(callId))
  assert.ok(roots.length >= 1)
  const rootTerminal = roots[roots.length - 1]!
  assert.deepEqual(rootTerminal._meta, parentMeta)
  assert.equal(rootTerminal.rawOutput, 'background finished')
  assert.doesNotMatch(outputText(rootTerminal.rawOutput), /running.*background/i)
  assert.ok(events.indexOf(thought) < events.indexOf(rootTerminal))
  assert.ok(events.indexOf(message) < events.indexOf(rootTerminal))

  const cleared = events.find((event): event is IdleTurnState =>
    event.type === 'turn_state' && event.state === 'idle' && Array.isArray(event.background) && event.background.length === 0
  )
  assert.ok(cleared)
  assert.deepEqual(cleared.background, [])
  assert.equal(cleared._meta, undefined)
  assert.deepEqual(f.session.backgroundWork(), [])

  const count = f.conn.updates.length
  f.session.dispose()
  appendFileSync(f.childFile, childAssistant('late output', 'late thought', 3))
  f.meta('completed', false)
  f.proc.emit({ type: 'agent_end' })
  await delay(250)
  assert.equal(f.conn.updates.length, count)
})
