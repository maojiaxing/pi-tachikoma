import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { SubagentBridge, childHistoryUpdates, resolveChildArtifact } from '../../src/acp/core/subagent-bridge.ts'
import type { AgentEvent } from '../../src/acp/core/events.ts'

const line = (value: unknown) => JSON.stringify(value) + '\n'
const message = (text: string, timestamp = 1) => line({ type: 'message', message: { role: 'assistant', timestamp, content: [{ type: 'text', text }] } })

function fixture(t: import('node:test').TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'subagent-bridge-'))
  const parent = join(root, 'time_parent.jsonl')
  const directory = join(root, 'subagents', 'parent')
  mkdirSync(directory, { recursive: true })
  writeFileSync(parent, line({ type: 'session', id: 'parent', cwd: root }))
  const child = join(directory, 'time_child.jsonl')
  writeFileSync(child, line({ type: 'session', id: 'child', cwd: root }) + line({ type: 'message', message: { role: 'user', content: 'original task' } }))
  const metaFile = join(directory, 'agent-abcd1234.meta.json')
  const outputFile = join(directory, 'agent-abcd1234.output.md')
  const meta = (state: string, sessionFile = child) => {
    writeFileSync(metaFile + '.tmp', JSON.stringify({ id: 'abcd1234', directory, outputFile, state, sessionFile }))
    renameSync(metaFile + '.tmp', metaFile)
  }
  meta('running')
  const updates: AgentEvent[] = []
  const bridge = new SubagentBridge({ parentSessionFile: parent, emit: update => updates.push(update) })
  t.after(() => { bridge.dispose(); rmSync(root, { recursive: true, force: true }) })
  const result = (status = 'running', extra = {}) => ({ details: { agentId: 'abcd1234', sessionFile: child, status, ...extra } })
  return { root, parent, directory, child, meta, updates, bridge, result, outputFile }
}

async function until(check: () => boolean) {
  const end = Date.now() + 3000
  while (!check()) {
    assert.ok(Date.now() < end, 'timed out waiting for child updates')
    await delay(10)
  }
}

const texts = (updates: AgentEvent[]) => updates.filter(e => e.type === 'agent_message_chunk').map(e => e.content.type === 'text' ? e.content.text : '')

test('tails complete UTF-8 lines only, skips the initial prompt and does not repeat content', async t => {
  const f = fixture(t)
  f.bridge.onToolResult('call', f.result())
  const body = Buffer.from(message('你好 🌍'))
  const split = body.indexOf(Buffer.from('🌍')) + 2
  appendFileSync(f.child, body.subarray(0, split))
  f.bridge.onToolResult('call', f.result())
  assert.deepEqual(texts(f.updates), [])
  appendFileSync(f.child, body.subarray(split))
  await until(() => texts(f.updates).length === 1)
  f.bridge.onToolResult('call', f.result())
  assert.deepEqual(texts(f.updates), ['你好 🌍'])
  assert.equal(f.updates.some(e => e.type === 'user_message_chunk'), false)
  const childMessage = f.updates.find(e => e.type === 'agent_message_chunk')!
  assert.deepEqual(childMessage._meta, { parentToolCallId: 'call', subagent: { parentToolCallId: 'call', agentId: 'abcd1234', sessionId: 'child' } })
})

test('atomic metadata replacement drains background output before a single root terminal update', async t => {
  const f = fixture(t)
  f.bridge.onToolResult('call', f.result('async_launched'))
  assert.deepEqual(f.bridge.backgroundWork(), [{ type: 'tool_call', toolCallId: 'call' }])
  appendFileSync(f.child, message('finished'))
  f.meta('completed')
  await until(() => f.updates.some(e => e.type === 'tool_call_update' && e.status === 'completed'))
  const root = f.updates.filter(e => e.type === 'tool_call_update' && e.status === 'completed')
  assert.equal(root.length, 1)
  assert.equal(root[0]?.type === 'tool_call_update' && root[0].rawOutput, 'finished')
  assert.equal(root[0]?._meta?.parentToolCallId, undefined)
  assert.ok(f.updates.findIndex(e => e.type === 'agent_message_chunk') < f.updates.indexOf(root[0]!))
  assert.deepEqual(f.bridge.backgroundWork(), [])
  f.bridge.onToolResult('call', f.result('async_launched'))
  assert.equal(f.updates.filter(e => e.type === 'tool_call_update' && e.status === 'completed').length, 1)
})

test('foreground completion emits scoped idle without duplicating the normal parent terminal event', t => {
  const f = fixture(t)
  appendFileSync(f.child, message('done'))
  f.bridge.onToolResult('call', f.result('completed'))
  assert.deepEqual(texts(f.updates), ['done'])
  assert.ok(f.updates.some(e => e.type === 'turn_state' && e.state === 'idle' && e.stopReason === 'end_turn'))
  assert.equal(f.updates.some(e => e.type === 'tool_call_update' && e.status === 'completed'), false)
})

test('failed and stopped metadata converge to failed parent and scoped error', async t => {
  for (const state of ['failed', 'stopped']) {
    const f = fixture(t)
    f.bridge.onToolResult('call', f.result('async_launched'))
    f.meta(state)
    await until(() => f.updates.some(e => e.type === 'tool_call_update' && e.status === 'failed'))
    assert.ok(f.updates.some(e => e.type === 'turn_state' && e.state === 'idle' && e.stopReason === 'error'))
  }
})

test('drains a final message larger than a read chunk before converging', t => {
  const f = fixture(t)
  const text = '界'.repeat(100_000)
  appendFileSync(f.child, message(text))
  f.meta('completed')
  f.bridge.onToolResult('call', f.result('async_launched'))
  assert.deepEqual(texts(f.updates), [text])
  assert.ok(f.updates.some(e => e.type === 'tool_call_update' && e.status === 'completed'))
})

test('replay unwraps messages and hands off at EOF without duplicate live history', async t => {
  const f = fixture(t)
  appendFileSync(f.child, message('history'))
  const replay = f.bridge.replay('call', f.result('async_launched'))
  assert.deepEqual(texts(replay), ['history'])
  appendFileSync(f.child, message('later', 2))
  await until(() => texts(f.updates).length === 1)
  assert.deepEqual(texts(f.updates), ['later'])
  const historyId = replay.find(e => e.type === 'agent_message_chunk')!
  const liveId = f.updates.find(e => e.type === 'agent_message_chunk')!
  assert.notEqual('messageId' in historyId && historyId.messageId, 'messageId' in liveId && liveId.messageId)
})

test('restored results resolve metadata without a sessionFile and converge stale background cards', t => {
  const f = fixture(t)
  appendFileSync(f.child, message('saved'))
  f.meta('completed')
  const replay = f.bridge.replay('call', { details: { outputFile: f.outputFile, status: 'async_launched' } })
  assert.deepEqual(texts(replay), ['saved'])
  assert.ok(replay.some(e => e.type === 'tool_call_update' && e.status === 'completed' && e.rawOutput === 'saved'))
})

test('resumed live sessions start at EOF, and disposal stops subsequent output', async t => {
  const f = fixture(t)
  appendFileSync(f.child, message('old'))
  f.bridge.onToolResult('call', f.result('running', { resumed: true }))
  assert.deepEqual(texts(f.updates), [])
  appendFileSync(f.child, message('new', 2))
  await until(() => texts(f.updates).length === 1)
  assert.deepEqual(texts(f.updates), ['new'])
  f.bridge.dispose()
  const count = f.updates.length
  appendFileSync(f.child, message('after disposal', 3))
  f.meta('completed')
  await delay(150)
  assert.equal(f.updates.length, count)
})

test('rejects traversal, mismatched headers and symlinks without reading outside the parent subtree', t => {
  const f = fixture(t)
  const external = join(f.root, 'time_external.jsonl')
  writeFileSync(external, line({ type: 'session', id: 'external', cwd: f.root }) + message('secret'))
  assert.equal(resolveChildArtifact(f.parent, '../bad'), null)
  // With no trusted metadata fallback, an outside detail cannot resolve a transcript.
  rmSync(join(f.directory, 'agent-abcd1234.meta.json'))
  assert.equal(resolveChildArtifact(f.parent, 'abcd1234', { sessionFile: external })?.sessionFile, null)
  writeFileSync(f.child, line({ type: 'session', id: 'wrong', cwd: f.root }))
  assert.equal(resolveChildArtifact(f.parent, 'abcd1234', { sessionFile: f.child })?.sessionFile, null)
  rmSync(f.child)
  symlinkSync(external, f.child)
  assert.equal(resolveChildArtifact(f.parent, 'abcd1234', { sessionFile: f.child })?.sessionFile, null)
})

test('history translation gives each child its own message id namespace', t => {
  const f = fixture(t)
  appendFileSync(f.child, message('saved'))
  const child = resolveChildArtifact(f.parent, 'abcd1234')!
  const a = childHistoryUpdates(child, 'call-a').find(e => e.type === 'agent_message_chunk')!
  const b = childHistoryUpdates({ ...child, agentId: '1234abcd' }, 'call-b').find(e => e.type === 'agent_message_chunk')!
  assert.notEqual('messageId' in a && a.messageId, 'messageId' in b && b.messageId)
})
