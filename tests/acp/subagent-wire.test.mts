import test from 'node:test'
import assert from 'node:assert/strict'
import { IdleStateUpdate, SessionUpdate, StateUpdate } from '@agentclientprotocol/sdk/experimental/v2/unstable'
import type { AgentEvent } from '../../src/acp/core/events.ts'
import { piMessageToUpdates } from '../../src/acp/core/translate/replay.ts'
import { toolResultToContent } from '../../src/acp/core/translate/pi-tools.ts'
import {
  ToolCallProjector,
  childSubagentMeta,
  parentSubagentMeta
} from '../../src/acp/core/translate/tool-events.ts'
import { translateUpdate as v1Update } from '../../src/acp/adapters/v1/wire.ts'
import { translateUpdate as v2Update, terminalUpdates } from '../../src/acp/adapters/v2/wire.ts'

const parentMeta = parentSubagentMeta('agent-1', 'session-1')
const childMeta = childSubagentMeta('call-1', 'agent-1', 'session-1')

test('parent and child subagent metadata keep parent calls root-scoped and child calls scoped', () => {
  assert.deepEqual(parentMeta, { subagent: { agentId: 'agent-1', sessionId: 'session-1' } })
  assert.equal('parentToolCallId' in (parentMeta as Record<string, unknown>), false)
  assert.deepEqual(childMeta, {
    parentToolCallId: 'call-1',
    subagent: { parentToolCallId: 'call-1', agentId: 'agent-1', sessionId: 'session-1' }
  })
})

test('ToolCallProjector attaches root parent metadata on update and end without parentToolCallId', () => {
  const emitted: AgentEvent[] = []
  const projector = new ToolCallProjector({ emit: update => emitted.push(update), cwd: '/repo' })
  const details = {
    agentId: 'agent-1',
    sessionFile: '/tmp/sessions/2026-01-01T00-00-00_session-1.jsonl',
    status: 'running'
  }
  projector.onStart({ toolCallId: 'call-1', toolName: 'Agent', args: { prompt: 'check' } })
  projector.onUpdate({
    toolCallId: 'call-1',
    partialResult: { content: [{ type: 'text', text: 'working' }], details }
  })
  projector.onEnd({
    toolCallId: 'call-1',
    result: { content: [{ type: 'text', text: 'done' }], details: { ...details, status: 'completed' } }
  })

  const updates = emitted.filter(event => event.type === 'tool_call_content_chunk' || event.type === 'tool_call_update')
  assert.deepEqual(updates.map(event => event.type), ['tool_call_content_chunk', 'tool_call_update', 'tool_call_update'])
  assert.equal(updates[1]?.type === 'tool_call_update' && updates[1].status, 'in_progress')
  assert.equal(updates[2]?.type === 'tool_call_update' && updates[2].status, 'completed')
  for (const update of updates) {
    assert.deepEqual(update._meta, parentMeta)
    assert.equal('parentToolCallId' in (update._meta as Record<string, unknown>), false)
  }
})

test('historical Agent tool replay attaches parent metadata to both synthetic updates', () => {
  const message = {
    role: 'toolResult',
    toolCallId: 'call-1',
    toolName: 'Agent',
    content: [{ type: 'text', text: 'child result' }],
    details: {
      agentId: 'agent-1',
      sessionFile: '/home/user/sessions/2026-01-01T00-00-00_session-1.jsonl',
      status: 'completed'
    }
  }
  const updates = piMessageToUpdates(message, {
    nextMessageId: () => 'message-1',
    richToolContent: result => toolResultToContent(result),
    cwd: '/repo'
  })
  assert.deepEqual(updates.map(update => update.type), ['tool_call', 'tool_call_update'])
  for (const update of updates) {
    assert.equal(update.type === 'tool_call' || update.type === 'tool_call_update' ? update.toolCallId : undefined, 'call-1')
    assert.deepEqual(update._meta, parentMeta)
    assert.equal('parentToolCallId' in (update._meta as Record<string, unknown>), false)
  }
})

test('v1 and v2 wire preserve scoped message and tool content metadata', () => {
  for (const type of ['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk'] as const) {
    const event = {
      type,
      messageId: 'message-1',
      content: { type: 'text', text: 'child message' },
      _meta: childMeta
    } satisfies AgentEvent
    assert.deepEqual(v1Update(event), {
      sessionUpdate: type,
      messageId: 'message-1',
      content: event.content,
      _meta: childMeta
    })
    assert.deepEqual(v2Update(event), {
      sessionUpdate: type,
      messageId: 'message-1',
      content: event.content,
      _meta: childMeta
    })
  }

  const chunk: AgentEvent = {
    type: 'tool_call_content_chunk',
    toolCallId: 'call-1',
    content: { type: 'content', content: { type: 'text', text: 'child output' } },
    _meta: childMeta
  }
  assert.deepEqual(v1Update(chunk), {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-1',
    content: [{ type: 'content', content: { type: 'text', text: 'child output' } }],
    _meta: childMeta
  })
  const wireChunk = v2Update(chunk)
  assert.ok(wireChunk && SessionUpdate.isToolCallContentChunk(wireChunk))
  assert.deepEqual(wireChunk, {
    sessionUpdate: 'tool_call_content_chunk',
    toolCallId: 'call-1',
    content: { type: 'content', content: { type: 'text', text: 'child output' } },
    _meta: childMeta
  })

  const toolUpdate: AgentEvent = {
    type: 'tool_call_update',
    toolCallId: 'call-1',
    status: 'in_progress',
    content: null,
    _meta: childMeta
  }
  assert.deepEqual(v1Update(toolUpdate), {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-1',
    status: 'in_progress',
    content: null,
    _meta: childMeta
  })
  assert.deepEqual(v2Update(toolUpdate), {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-1',
    status: 'in_progress',
    content: null,
    _meta: childMeta
  })
})

test('v2 terminalUpdates keeps scoped metadata on every emitted frame', () => {
  const event: AgentEvent = {
    type: 'tool_call_update',
    toolCallId: 'call-1',
    status: 'completed',
    terminal: { cwd: '/repo', data: 'child output', exitCode: 0 },
    _meta: childMeta
  }
  const frames = terminalUpdates(event)
  assert.deepEqual(frames, [
    { sessionUpdate: 'terminal_update', terminalId: 'call-1', cwd: '/repo', _meta: childMeta },
    {
      sessionUpdate: 'terminal_output_chunk',
      terminalId: 'call-1',
      data: Buffer.from('child output').toString('base64'),
      _meta: childMeta
    },
    { sessionUpdate: 'terminal_update', terminalId: 'call-1', exitStatus: { exitCode: 0 }, _meta: childMeta }
  ])
  for (const frame of frames) assert.deepEqual(frame._meta, childMeta)
})

test('v2 wire maps native subagent upserts and tool session references', () => {
  const running = v2Update({ type: 'subagent', sessionId: 'child-1', title: 'explorer', description: 'searches', state: 'running' })
  assert.deepEqual(running, {
    sessionUpdate: 'subagent_update', sessionId: 'child-1', title: 'explorer', description: 'searches', state: { state: 'running' }
  })
  assert.ok(running && SessionUpdate.isSubagentUpdate(running))
  const finished = v2Update({ type: 'subagent', sessionId: 'child-1', state: 'idle', stopReason: 'error' })
  assert.deepEqual(finished, {
    sessionUpdate: 'subagent_update', sessionId: 'child-1', state: { state: 'idle', stopReason: 'error' }
  })
  assert.equal(v1Update({ type: 'subagent', sessionId: 'child-1', state: 'idle' }), null)

  const referenced: AgentEvent = {
    type: 'tool_call_update', toolCallId: 'call-1', status: 'completed', sessionId: 'child-1',
    content: [{ type: 'content', content: { type: 'text', text: 'done' } }]
  }
  const wire = v2Update(referenced)
  assert.ok(wire && SessionUpdate.isToolCallUpdate(wire))
  assert.deepEqual(wire.content, [
    { type: 'content', content: { type: 'text', text: 'done' } },
    { type: 'session', sessionId: 'child-1' }
  ])
  // v1 keeps working through legacy scoped _meta pointers instead of a native reference.
  const legacy = v1Update({ type: 'tool_call_update', toolCallId: 'call-1', sessionId: 'child-1' })
  assert.deepEqual(legacy, {
    sessionUpdate: 'tool_call_update', toolCallId: 'call-1',
    _meta: { subagent: { sessionId: 'child-1' } }
  })
})

test('v2 scoped turn_state error is accepted as an SDK idle error state update', () => {
  const wire = v2Update({ type: 'turn_state', state: 'idle', stopReason: 'error', error: { code: -32603, message: 'boom' }, _meta: childMeta })
  assert.deepEqual(wire, {
    sessionUpdate: 'state_update',
    state: 'idle',
    stopReason: 'error',
    error: { code: -32603, message: 'boom' },
    _meta: childMeta
  })
  assert.ok(wire && SessionUpdate.isStateUpdate(wire))
  assert.ok(StateUpdate.isIdle(wire))
  assert.ok(IdleStateUpdate.isError(wire))
  assert.deepEqual(wire._meta, childMeta)
})

test('v2 wire maps full subagent_update fields, session_message, and strips targetSessionId while v1 drops v2-only events', () => {
  const full = v2Update({
    type: 'subagent',
    sessionId: 'child-1',
    title: 'worker',
    description: 'runs checks',
    cwd: '/repo/worktree',
    additionalDirectories: ['/extra'],
    capabilities: { cancel: {} },
    state: 'idle',
    stopReason: 'error',
    error: { code: -32603, message: 'failed test' },
    background: [{ type: 'subagent', sessionId: 'grandchild-1' }],
    _meta: { agentId: 'abcd1234' },
    targetSessionId: 'parent-1'
  })
  assert.ok(full && SessionUpdate.isSubagentUpdate(full))
  assert.equal('targetSessionId' in full, false)
  assert.deepEqual(full, {
    sessionUpdate: 'subagent_update',
    sessionId: 'child-1',
    title: 'worker',
    description: 'runs checks',
    cwd: '/repo/worktree',
    additionalDirectories: ['/extra'],
    capabilities: { cancel: {} },
    state: {
      state: 'idle',
      stopReason: 'error',
      error: { code: -32603, message: 'failed test' },
      background: [{ type: 'subagent', sessionId: 'grandchild-1' }]
    },
    _meta: { agentId: 'abcd1234' }
  })

  const sm: AgentEvent = {
    type: 'session_message',
    messageId: 'm-out',
    senderSessionId: 'parent-1',
    recipientSessionId: 'child-1',
    recipientMessageId: 'm-in',
    content: [{ type: 'text', text: 'do task' }],
    targetSessionId: 'parent-1'
  }
  const wireSm = v2Update(sm)
  assert.ok(wireSm && SessionUpdate.isSessionMessage(wireSm))
  assert.equal('targetSessionId' in wireSm, false)
  assert.equal(v1Update(sm), null)

  const smChunk: AgentEvent = {
    type: 'session_message_chunk',
    messageId: 'm-out',
    content: { type: 'text', text: 'part' },
    targetSessionId: 'child-1'
  }
  const wireChunk = v2Update(smChunk)
  assert.ok(wireChunk && SessionUpdate.isSessionMessageChunk(wireChunk))
  assert.equal('targetSessionId' in wireChunk, false)
  assert.equal(v1Update(smChunk), null)
})
