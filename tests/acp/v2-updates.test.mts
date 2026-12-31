import test from 'node:test'
import assert from 'node:assert/strict'
import { SessionUpdate, RequestPermissionSubject, ToolCallContent, AvailableCommand } from '@agentclientprotocol/sdk/experimental/v2/unstable'
import type { AgentEvent, ConfigOption } from '../../src/acp/core/events.ts'
import { translateUpdate as v1Update, configOption, promptResponse } from '../../src/acp/adapters/v1/wire.ts'
import { translateUpdate, terminalUpdates, capabilities, clientCapabilities, sessionRequest, promptRequest, configRequest, permissionRequest, permissionResponse, elicitationResponse } from '../../src/acp/adapters/v2/wire.ts'

const model: ConfigOption = {
  type: 'select', configId: 'model', name: 'Model', currentValue: 'p/m',
  options: [{ name: 'Model', value: 'p/m' }]
}

test('both adapters map neutral config identifiers without mutating core options', () => {
  const event: AgentEvent = { type: 'config_option_update', configOptions: [model] }
  const v2 = translateUpdate(event)
  assert.deepEqual(v2, { sessionUpdate: 'config_option_update', configOptions: [model] })
  assert.ok(v2 && SessionUpdate.isConfigOptionUpdate(v2))
  assert.deepEqual(v1Update(event), { sessionUpdate: 'config_option_update', configOptions: [configOption(model)] })
  assert.deepEqual(configOption(model), { type: 'select', id: 'model', name: 'Model', currentValue: 'p/m', options: model.options })
  assert.equal('id' in model, false)
})

test('v1 drops core turn state and complete user messages while v2 validates them', () => {
  const events: AgentEvent[] = [
    { type: 'turn_state', state: 'running' },
    { type: 'user_message', messageId: 'user-1', content: [{ type: 'text', text: 'hello' }] },
    { type: 'turn_state', state: 'idle', stopReason: 'end_turn', usage: { totalTokens: 3, inputTokens: 2, outputTokens: 1 } }
  ]
  for (const event of events) {
    assert.equal(v1Update(event), null)
    const wire = translateUpdate(event)
    assert.ok(wire)
    assert.ok(SessionUpdate.isStateUpdate(wire) || SessionUpdate.isUserMessage(wire))
  }
  assert.deepEqual(promptResponse({ userMessageId: 'user-1', stopReason: 'end_turn' }), { stopReason: 'end_turn' })
})

test('chunk updates preserve ids and metadata, and allocate ids only when absent', () => {
  let counter = 0
  for (const type of ['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk'] as const) {
    const event = { type, messageId: 'm', content: { type: 'text', text: 'hello' }, _meta: { custom: true } } satisfies AgentEvent
    const wire = translateUpdate(event, () => String(++counter))
    assert.deepEqual(wire, { sessionUpdate: type, messageId: 'm', content: event.content, _meta: event._meta })
    assert.equal(counter, 0)
  }
  const event: AgentEvent = { type: 'agent_message_chunk', content: { type: 'text', text: 'notice' } }
  const first = translateUpdate(event, () => String(++counter))
  const second = translateUpdate(event, () => String(++counter))
  assert.ok(first && SessionUpdate.isAgentMessageChunk(first))
  assert.ok(second && SessionUpdate.isAgentMessageChunk(second))
  assert.equal(first.messageId, '1')
  assert.equal(second.messageId, '2')
})

test('SDK 2.15 commands require both command and input discriminants', () => {
  const event: AgentEvent = { type: 'available_commands_update', availableCommands: [
    { name: 'help', description: 'Help' },
    { name: 'model', description: 'Choose a model', input: { hint: 'model', _meta: { custom: true } } }
  ] }
  const wire = translateUpdate(event)
  assert.ok(wire && SessionUpdate.isAvailableCommandsUpdate(wire))
  assert.deepEqual(wire.availableCommands, [
    { type: 'command', name: 'help', description: 'Help' },
    { type: 'command', name: 'model', description: 'Choose a model', input: { type: 'text', hint: 'model', _meta: { custom: true } } }
  ])
  assert.equal(AvailableCommand.isCommand(JSON.parse(JSON.stringify(event.availableCommands[0]))), false)
})

test('tool calls use v2 updates and convert old/new text diffs into valid patches', () => {
  const event: AgentEvent = { type: 'tool_call', toolCallId: 't', title: 'edit', kind: 'edit', status: 'pending', content: [
    { type: 'diff', path: '/repo/file', oldText: 'before\n', newText: 'after' },
    { type: 'terminal', terminalId: 'term' },
    { type: 'content', content: { type: 'text', text: 'done' } }
  ] }
  const wire = translateUpdate(event)
  assert.ok(wire && SessionUpdate.isToolCallUpdate(wire))
  const diff = wire.content?.[0]
  assert.ok(diff && ToolCallContent.isDiff(diff))
  assert.deepEqual(diff.changes, [{ operation: 'modify', path: '/repo/file' }])
  assert.equal(diff.patch?.format, 'git_patch')
  assert.ok(diff.patch?.text.startsWith('diff --git /repo/file /repo/file\n--- /repo/file\n+++ /repo/file\n'))
  assert.match(diff.patch?.text ?? '', /-before\n\+after\n\\ No newline at end of file/)
  assert.equal(ToolCallContent.isDiff(JSON.parse(JSON.stringify(event.content?.[0]))), false)
  const { type, ...rest } = event
  assert.deepEqual(v1Update(event), { ...rest, sessionUpdate: 'tool_call' })
})

test('unusual diff paths retain structured operations and before/after text', () => {
  const path = '/repo/space "quote"\ttab\nline'
  const wire = translateUpdate({ type: 'tool_call_update', toolCallId: 't', content: [{ type: 'diff', path, oldText: 'a\r\nb', newText: 'c\r\nd\n' }] })
  assert.ok(wire && SessionUpdate.isToolCallUpdate(wire))
  const diff = wire.content?.[0]
  assert.ok(diff && ToolCallContent.isDiff(diff))
  assert.deepEqual(diff.changes, [{ operation: 'modify', path }])
  assert.equal(diff.patch, undefined)
  assert.deepEqual(wire.content?.[1], { type: 'content', content: { type: 'text', text: path + '\nBefore:\na\r\nb\nAfter:\nc\r\nd\n' } })
})

test('relative diffs fall back to before/after text without invalid v2 paths', () => {
  const wire = translateUpdate({ type: 'tool_call_update', toolCallId: 't', content: [{ type: 'diff', path: 'relative.ts', oldText: 'before', newText: 'after' }] })
  assert.ok(wire && SessionUpdate.isToolCallUpdate(wire))
  assert.deepEqual(wire.content, [{ type: 'content', content: { type: 'text', text: 'relative.ts\nBefore:\nbefore\nAfter:\nafter' } }])
})

test('diff patches preserve CRLF and newline termination for ordinary absolute paths', () => {
  const wire = translateUpdate({ type: 'tool_call_update', toolCallId: 't', content: [{ type: 'diff', path: '/repo/file', oldText: 'a\r\nb', newText: 'c\r\nd\n' }] })
  assert.ok(wire && SessionUpdate.isToolCallUpdate(wire))
  const diff = wire.content?.[0]
  assert.ok(diff && ToolCallContent.isDiff(diff))
  assert.equal(diff.patch?.text, 'diff --git /repo/file /repo/file\n--- /repo/file\n+++ /repo/file\n@@ -1,2 +1,2 @@\n-a\r\n-b\n\\ No newline at end of file\n+c\r\n+d\n')
})

test('new-file diffs have add operation and preserve empty-file content', () => {
  const wire = translateUpdate({ type: 'tool_call_update', toolCallId: 't', content: [
    { type: 'diff', path: '/repo/new', newText: '' }
  ] })
  assert.ok(wire && SessionUpdate.isToolCallUpdate(wire))
  const diff = wire.content?.[0]
  assert.ok(diff && ToolCallContent.isDiff(diff))
  assert.deepEqual(diff.changes, [{ operation: 'add', path: '/repo/new' }])
  assert.match(diff.patch?.text ?? '', /new file mode 100644\n$/)
})

test('terminal lifecycle preserves v1 extensions and sends v2 native chunks before exit', () => {
  const started = { type: 'tool_call', toolCallId: 't', title: 'bash', terminal: { cwd: '/repo' } } satisfies AgentEvent
  const ended = { type: 'tool_call_update', toolCallId: 't', terminal: { data: 'hi 🌍', exitCode: 0 }, status: 'completed' } satisfies AgentEvent
  assert.deepEqual(v1Update(started), { sessionUpdate: 'tool_call', toolCallId: 't', title: 'bash', content: [{ type: 'terminal', terminalId: 't' }], _meta: { terminal_info: { terminal_id: 't', cwd: '/repo' } } })
  assert.deepEqual(v1Update(ended), { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed', _meta: { terminal_output: { terminal_id: 't', data: 'hi 🌍' }, terminal_exit: { terminal_id: 't', exit_code: 0, signal: null } } })
  assert.deepEqual(translateUpdate(started), { sessionUpdate: 'tool_call_update', toolCallId: 't', title: 'bash', content: [{ type: 'terminal', terminalId: 't' }] })
  assert.deepEqual(terminalUpdates(started), [{ sessionUpdate: 'terminal_update', terminalId: 't', cwd: '/repo' }])
  assert.deepEqual(terminalUpdates(ended), [{ sessionUpdate: 'terminal_output_chunk', terminalId: 't', data: Buffer.from('hi 🌍').toString('base64') }, { sessionUpdate: 'terminal_update', terminalId: 't', exitStatus: { exitCode: 0 } }])
})

test('v1 keeps display paths while v2 uses the canonical diff path', () => {
  const diff = { type: 'diff', path: 'file', newText: 'hello' } as const
  const event: AgentEvent = { type: 'tool_call_update', toolCallId: 't', content: [{ ...diff, absolutePath: '/repo/file' }] }
  assert.deepEqual(v1Update(event), { sessionUpdate: 'tool_call_update', toolCallId: 't', content: [diff] })
  const wire = translateUpdate(event)
  assert.ok(wire && SessionUpdate.isToolCallUpdate(wire))
  const item = wire.content?.[0]
  assert.ok(item && ToolCallContent.isDiff(item))
  assert.deepEqual(item.changes, [{ operation: 'add', path: '/repo/file' }])
})

test('plans map legacy entries to a stable v2 id and preserve items, markdown and removal', () => {
  const entries = [{ content: 'Ship', priority: 'high' as const, status: 'pending' as const }]
  const legacy = { type: 'plan', entries } satisfies AgentEvent
  assert.deepEqual(v1Update(legacy), { sessionUpdate: 'plan', entries })
  assert.deepEqual(translateUpdate(legacy), { sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'plan', entries } })
  const events: AgentEvent[] = [
    { type: 'plan_update', plan: { type: 'items', planId: 'p', entries } },
    { type: 'plan_update', plan: { type: 'markdown', planId: 'p', content: '# Ship' } },
    { type: 'plan_removed', planId: 'p' }
  ]
  for (const event of events) {
    const { type, ...payload } = event
    const expected = { sessionUpdate: type, ...payload }
    assert.deepEqual(v1Update(event), expected)
    assert.deepEqual(translateUpdate(event), expected)
  }
})

test('operational updates preserve payload and explicit nulls; modes stay v1 only', () => {
  const events: AgentEvent[] = [
    { type: 'compaction_summary_chunk', compactionId: 'c', content: { type: 'text', text: 'summary fragment' } },
    { type: 'usage_update', used: 12, size: 200, cost: { amount: 0.1, currency: 'USD' } },
    { type: 'session_info_update', title: null, _meta: { queueDepth: 1 } },
    { type: 'notice', severity: 'warning', title: 'compacting' },
    { type: 'compaction_update', compactionId: 'c', status: 'completed', summary: [{ type: 'text', text: 'summary' }] }
  ]
  for (const event of events) {
    const { type, ...rest } = event
    assert.deepEqual(translateUpdate(event), { ...rest, sessionUpdate: type })
    assert.deepEqual(v1Update(event), { ...rest, sessionUpdate: type })
  }
  assert.equal(translateUpdate({ type: 'current_mode_update', currentModeId: 'high' }), null)
})

test('v2 maps terminal final messages and streamed tool content while v1 drops v2-only chunks', () => {
  const events: AgentEvent[] = [
    { type: 'agent_message', messageId: 'a1', content: [{ type: 'text', text: 'answer' }] },
    { type: 'agent_thought', messageId: 'a1:thought', content: [{ type: 'text', text: 'reason' }] },
    { type: 'tool_call_content_chunk', toolCallId: 'tool-1', content: { type: 'content', content: { type: 'text', text: 'partial' } } }
  ]
  const mapped = events.map(event => translateUpdate(event))
  assert.ok(mapped[0] && SessionUpdate.isAgentMessage(mapped[0]))
  assert.ok(mapped[1] && SessionUpdate.isAgentThought(mapped[1]))
  assert.ok(mapped[2] && SessionUpdate.isToolCallContentChunk(mapped[2]))
  assert.deepEqual(mapped.map(update => update?.sessionUpdate), ['agent_message', 'agent_thought', 'tool_call_content_chunk'])
  assert.deepEqual(events.map(event => v1Update(event)), [null, null, null])
})

test('v2 capabilities use object flags nested under session and normalize client support', () => {
  assert.deepEqual(capabilities(), { session: { prompt: { image: {}, ...(process.env.PI_ACP_ENABLE_EMBEDDED_CONTEXT === 'true' ? { embeddedContext: {} } : {}) }, mcp: { stdio: {}, http: {}, acp: {} }, delete: {}, fork: {}, status: {}, options: {}, title: {} } })
  assert.equal(clientCapabilities({ auth: { terminal: {} } }).auth?.terminal, true)
  assert.equal(clientCapabilities({}).auth?.terminal, false)
  assert.deepEqual(clientCapabilities({}).session, { notices: {}, compaction: {} })
})

test('v2 MCP stdio discriminants normalize to the core shape; unadvertised transports fail', () => {
  const mapped = sessionRequest({ cwd: '/repo', mcpServers: [
    { type: 'stdio', name: 's', command: '/bin/server' }, { type: 'http', name: 'h', url: 'https://example.test/mcp' }
  ] })
  assert.deepEqual(mapped.mcpServers, [
    { name: 's', command: '/bin/server', args: [], env: [] }, { type: 'http', name: 'h', url: 'https://example.test/mcp', headers: [] }
  ])
  assert.throws(() => sessionRequest({ cwd: '/repo', mcpServers: [{ type: '_future', name: 'future' }] }), { code: -32602 })
  assert.throws(() => sessionRequest({ cwd: '/repo', mcpServers: [{ type: 'stdio', name: 's', command: 'relative' }] }), { code: -32602 })
})

test('v2 input guards reject unsupported prompt and config variants', () => {
  assert.deepEqual(promptRequest({ sessionId: 's', prompt: [{ type: 'text', text: 'hello' }] }).prompt, [{ type: 'text', text: 'hello' }])
  assert.throws(() => promptRequest({ sessionId: 's', prompt: [{ type: '_future' }] }), { code: -32602 })
  assert.deepEqual(configRequest({ type: 'id', sessionId: 's', configId: 'model', value: 'p/m' }), { sessionId: 's', configId: 'model', value: 'p/m' })
  assert.throws(() => configRequest({ type: 'boolean', sessionId: 's', configId: 'model', value: true }), { code: -32602 })
  assert.throws(() => configRequest({ type: '_future', sessionId: 's', configId: 'model', value: 'p/m' }), { code: -32602 })
})

test('v2 SDK handshake and prompt response use validated shapes and the core user id', async t => {
  const { startWire } = await import('./helpers/wire.mts')
  const wire = await startWire()
  t.after(() => wire.server.dispose())
  const initialized = await wire.request(1, 'initialize', { protocolVersion: 2, info: { name: 'test', version: '1' }, capabilities: {} })
  assert.equal(initialized.error, undefined)
  assert.deepEqual(initialized.result, { protocolVersion: 2, info: { name: 'tachikoma-acp', title: 'Tachikoma ACP adapter', version: '0.1.0' }, capabilities: capabilities() })
  const { PiAcpAgent } = await import('../../src/acp/core/agent.ts')
  t.mock.method(PiAcpAgent.prototype, 'sessionStatus', async () => ({ status: 'open', state: { state: 'idle' } }))
  t.mock.method(PiAcpAgent.prototype, 'setSessionTitle', async () => ({ title: 'saved title' }))
  t.mock.method(PiAcpAgent.prototype, 'prompt', async () => ({ userMessageId: 'core-user', stopReason: 'end_turn', usage: { totalTokens: 3, inputTokens: 2, outputTokens: 1 } }))
  const result = await wire.request(2, 'session/prompt', { sessionId: 's', prompt: [{ type: 'text', text: 'hello' }] })
  assert.equal(result.error, undefined)
  assert.deepEqual(result.result, { messageId: 'core-user' })
  assert.equal(wire.received.some(message => message.method === 'session/update'), false)
  assert.deepEqual((await wire.request(6, 'session/status', { sessionId: 's' })).result, { status: 'open', state: { state: 'idle' } })
  assert.deepEqual((await wire.request(7, 'session/set_title', { sessionId: 's', title: 'saved title' })).result, { title: 'saved title' })
  const cursorFork = await wire.request(4, 'session/fork', { sessionId: 's', cwd: '/repo', cursorId: 'unknown' })
  assert.deepEqual(cursorFork.error && Reflect.get(cursorFork.error, 'code'), -32602)
  const { AgentError } = await import('../../src/acp/core/contracts.ts')
  t.mock.method(PiAcpAgent.prototype, 'closeSession', async () => { throw AgentError.invalidParams('test details') })
  const failed = await wire.request(5, 'session/close', { sessionId: 's' })
  assert.deepEqual(failed.error, { code: -32602, message: 'Invalid params', data: 'test details' })
  const unsupported = await wire.request(3, 'providers/list', {})
  assert.deepEqual(unsupported.error && Reflect.get(unsupported.error, 'code'), -32601)
})

test('v2 permissions supply required title and subject; unknown outcomes deny', () => {
  const request = permissionRequest({ sessionId: 's', toolCall: { toolCallId: 't', title: 'Approve?' }, options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }] })
  assert.equal(request.title, 'Approve?')
  assert.ok(request.subject && RequestPermissionSubject.isToolCall(request.subject))
  assert.equal(request.subject.toolCall.toolCallId, 't')
  assert.equal('toolCall' in request, false)
  assert.deepEqual(permissionResponse({ outcome: { outcome: 'selected', optionId: 'yes' } }), { outcome: { outcome: 'selected', optionId: 'yes' } })
  assert.deepEqual(permissionResponse({ outcome: { outcome: '_future' } }), { outcome: { outcome: 'cancelled' } })
  assert.deepEqual(elicitationResponse({ action: '_future' }), { action: 'cancel' })
})
