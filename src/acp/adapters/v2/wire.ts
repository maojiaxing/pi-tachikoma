import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import {
  ContentBlock, McpServer, RequestPermissionOutcome, CreateElicitationResponse,
  SetSessionConfigOptionRequest, assertSupportedMcpServers, RequestError,
  type AgentCapabilities, type AvailableCommand, type DiffChange, type ClientCapabilities as WireClientCapabilities,
  type NewSessionRequest, type PromptRequest, type RequestPermissionRequest, type RequestPermissionResponse,
  type SessionUpdate, type ToolCallContent, type ToolCallUpdate
} from '@agentclientprotocol/sdk/experimental/v2/unstable'
import type { AgentEvent, ToolCallContent as AgentToolContent } from '../../core/events.ts'
import type { AcpClient, ClientCapabilities } from '../../core/contracts.ts'
import type { PiAcpAgent } from '../../core/agent.ts'

type AgentPermission = Parameters<AcpClient['requestPermission']>[0]

export function capabilities(): AgentCapabilities {
  return {
    session: {
      prompt: {
        image: {},
        ...(process.env.PI_ACP_ENABLE_EMBEDDED_CONTEXT === 'true' ? { embeddedContext: {} } : {})
      },
      mcp: { stdio: {}, http: {}, acp: {} },
      delete: {},
      fork: {},
      status: {},
      options: {},
      title: {}
    }
  }
}

export function clientCapabilities(value: WireClientCapabilities = {}): ClientCapabilities {
  return {
    ...value,
    auth: { terminal: value.auth?.terminal != null },
    // v2 notices and compaction updates no longer require opt-in capability flags.
    session: { notices: {}, compaction: {} }
  }
}

export function sessionRequest(params: NewSessionRequest): Parameters<PiAcpAgent['newSession']>[0] {
  assertSupportedMcpServers(params.mcpServers, capabilities().session?.mcp)
  return {
    cwd: params.cwd,
    configOptions: params.configOptions,
    additionalDirectories: params.additionalDirectories,
    mcpServers: (params.mcpServers ?? []).map(server => {
      if (McpServer.isStdio(server)) {
        const { type, ...rest } = server
        return { ...rest, args: server.args ?? [], env: server.env ?? [] }
      }
      if (McpServer.isAcp(server)) return server
      if (McpServer.isHttp(server)) return { ...server, headers: server.headers ?? [] }
      throw RequestError.invalidParams('Unsupported MCP transport')
    }),
    _meta: params._meta
  }
}

export function promptRequest(params: PromptRequest): Parameters<PiAcpAgent['prompt']>[0] {
  return {
    ...params,
    prompt: params.prompt.map(block => {
      if (ContentBlock.isText(block) || ContentBlock.isImage(block) || ContentBlock.isAudio(block) ||
          ContentBlock.isResourceLink(block) || ContentBlock.isResource(block)) {
        const { annotations, ...rest } = block
        return { ...rest, ...(annotations === undefined ? {} : { annotations: annotations === null ? null : {
          ...annotations, audience: annotations.audience == null ? annotations.audience : annotations.audience.filter((role): role is 'user' | 'assistant' => role === 'user' || role === 'assistant')
        } }) }
      }
      throw RequestError.invalidParams('Unsupported prompt content type')
    })
  }
}

export function configRequest(params: SetSessionConfigOptionRequest): Parameters<PiAcpAgent['setSessionConfigOption']>[0] {
  if (!SetSessionConfigOptionRequest.isId(params)) {
    throw RequestError.invalidParams('Pi config options require an id value')
  }
  return { sessionId: params.sessionId, configId: params.configId, value: params.value }
}

function toolContent(content?: AgentToolContent[] | null): ToolCallContent[] | null | undefined {
  if (content == null) return content
  return content.flatMap((item): ToolCallContent[] => {
    if (item.type !== 'diff') return [item]
    const { oldText, newText, _meta } = item
    const path = item.absolutePath ?? item.path
    const text: ToolCallContent = { type: 'content', content: { type: 'text', text: path + '\nBefore:\n' + (oldText ?? '') + '\nAfter:\n' + newText } }
    if (!isAbsolute(path)) return [text]
    const change: DiffChange = oldText == null ? { operation: 'add', path } : { operation: 'modify', path }
    // Keep unusual names and binary text readable without inventing a git-quoting codec.
    if (/[^\x21\x23-\x5b\x5d-\x7e]/.test(path) || /[\0]/.test((oldText ?? '') + newText)) {
      return [{ type: 'diff', changes: [change], ...(_meta === undefined ? {} : { _meta }) }, text]
    }
    // Preserve the complete before/after text as a git patch; v2 removed the v1 text fields.
    const lines = (value: string) => value === '' ? [] : value.replace(/\n$/, '').split('\n')
    const before = lines(oldText ?? '')
    const after = lines(newText)
    const body = (value: string, rows: string[], sign: string) => rows.map(line => sign + line + '\n').join('') +
      (value && !value.endsWith('\n') ? '\\ No newline at end of file\n' : '')
    const patch = 'diff --git ' + path + ' ' + path + '\n' +
      (oldText == null ? 'new file mode 100644\n' : '') +
      (before.length || after.length ?
        '--- ' + (oldText == null ? '/dev/null' : path) + '\n+++ ' + path + '\n' +
        '@@ -' + (before.length ? 1 : 0) + ',' + before.length + ' +' + (after.length ? 1 : 0) + ',' + after.length + ' @@\n' +
        body(oldText ?? '', before, '-') + body(newText, after, '+') : '')
    return [{ type: 'diff', changes: [change],
      patch: { format: 'git_patch', text: patch }, ...(_meta === undefined ? {} : { _meta }) }]
  })
}

function toolCall(call: AgentPermission['toolCall']): ToolCallUpdate {
  const { content, ...rest } = call
  return { ...rest, ...(content === undefined ? {} : { content: toolContent(content) }) }
}

export function permissionRequest(params: AgentPermission): RequestPermissionRequest {
  const { toolCall: call, ...rest } = params
  return { ...rest, title: call.title ?? 'Pi permission request', subject: { type: 'tool_call', toolCall: toolCall(call) } }
}

export function permissionResponse(response: RequestPermissionResponse): Awaited<ReturnType<AcpClient['requestPermission']>> {
  return { outcome: RequestPermissionOutcome.isSelected(response.outcome)
    ? response.outcome : { outcome: 'cancelled' } }
}

export function elicitationResponse(response: CreateElicitationResponse): Awaited<ReturnType<AcpClient['createElicitation']>> {
  if (CreateElicitationResponse.isAccept(response) || CreateElicitationResponse.isDecline(response) || CreateElicitationResponse.isCancel(response)) return response
  return { action: 'cancel' }
}

export function terminalUpdates(event: AgentEvent): SessionUpdate[] {
  if ((event.type !== 'tool_call' && event.type !== 'tool_call_update') || !event.terminal) return []
  const { cwd, data, exitCode } = event.terminal
  const terminalId = event.toolCallId
  const meta = event._meta === undefined ? {} : { _meta: event._meta }
  const updates: SessionUpdate[] = []
  if (cwd !== undefined) updates.push({ sessionUpdate: 'terminal_update', terminalId, cwd, ...meta })
  if (data) updates.push({ sessionUpdate: 'terminal_output_chunk', terminalId, data: Buffer.from(data).toString('base64'), ...meta })
  if (exitCode !== undefined) updates.push({ sessionUpdate: 'terminal_update', terminalId, exitStatus: { exitCode }, ...meta })
  return updates
}

function tagged<T extends { type: string }>(event: T): Omit<T, 'type'> & { sessionUpdate: T['type'] } {
  const { type, ...rest } = event
  return { ...rest, sessionUpdate: event.type }
}

export function translateUpdate(rawEvent: AgentEvent, nextMessageId: () => string = randomUUID): SessionUpdate | null {
  const { targetSessionId: _targetSessionId, ...event } = rawEvent
  switch (event.type) {
    case 'plan': {
      const { type, entries, ...rest } = event
      return { ...rest, sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'plan', entries } }
    }
    case 'plan_update': return tagged(event)
    case 'plan_removed': return tagged(event)
    case 'replay_complete': return tagged(event)
    case 'compaction_summary_chunk': return tagged(event)
    case 'current_mode_update': return null
    case 'session_message': return tagged(event)
    case 'session_message_chunk': return tagged(event)
    case 'turn_state': {
      if (event.state === 'running') {
        const { type, ...rest } = event
        return { ...rest, sessionUpdate: 'state_update' }
      }
      const { type, stopReason, error, ...rest } = event
      // SDK 2.15 models each stop reason as a separate tagged variant.
      switch (stopReason) {
        case 'end_turn': return { ...rest, stopReason, sessionUpdate: 'state_update' }
        case 'max_tokens': return { ...rest, stopReason, sessionUpdate: 'state_update' }
        case 'max_turn_requests': return { ...rest, stopReason, sessionUpdate: 'state_update' }
        case 'refusal': return { ...rest, stopReason, sessionUpdate: 'state_update' }
        case 'cancelled': return { ...rest, stopReason, sessionUpdate: 'state_update' }
        case 'error': return { ...rest, stopReason, ...(error === undefined ? {} : { error }), sessionUpdate: 'state_update' }
        default: return { ...rest, ...(stopReason === null ? { stopReason } : {}), sessionUpdate: 'state_update' }
      }
    }
    case 'agent_message': return tagged(event)
    case 'agent_thought': return tagged(event)
    case 'subagent': {
      // Native v2 subagent upsert with the draft's strict patch semantics.
      const { type, state, stopReason, error, background, ...rest } = event
      const update: Record<string, unknown> = { ...rest }
      if (state === null) {
        update.state = null
      } else if (state !== undefined) {
        update.state = state === 'running'
          ? { state: 'running', ...(background === undefined ? {} : { background }) }
          : {
              state: 'idle',
              ...(stopReason ? { stopReason } : {}),
              ...(stopReason === 'error' && error !== undefined ? { error } : {}),
              ...(background === undefined ? {} : { background })
            }
      }
      return { sessionUpdate: 'subagent_update', ...update } as unknown as SessionUpdate
    }
    case 'tool_call_content_chunk': return { toolCallId: event.toolCallId, content: toolContent([event.content])?.[0]!, sessionUpdate: 'tool_call_content_chunk', ...(event._meta === undefined ? {} : { _meta: event._meta }) }
    case 'user_message_chunk':
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const { type, ...rest } = event
      const chunk = { ...rest, messageId: event.messageId ?? nextMessageId() }
      switch (type) {
        case 'user_message_chunk': return { ...chunk, sessionUpdate: type }
        case 'agent_message_chunk': return { ...chunk, sessionUpdate: type }
        case 'agent_thought_chunk': return { ...chunk, sessionUpdate: type }
      }
    }
    case 'tool_call':
    case 'tool_call_update': {
      const { type, terminal, sessionId, ...rest } = event
      const child = typeof sessionId === 'string' && sessionId ? sessionId : null
      const content = child == null
        ? toolContent(rest.content)
        : [...(toolContent(rest.content) ?? []), { type: 'session', sessionId: child } satisfies ToolCallContent]
      const { content: _, ...call } = rest as typeof rest & { content?: unknown }
      return { ...call, sessionUpdate: 'tool_call_update',
        ...(content === undefined ? {} : { content }),
        ...(terminal?.cwd === undefined ? {} : { content: [{ type: 'terminal', terminalId: event.toolCallId }] }) }
    }
    case 'available_commands_update': {
      const { type, availableCommands, ...rest } = event
      return { ...rest, sessionUpdate: type, availableCommands: availableCommands.map((command): AvailableCommand => {
        const { input, ...rest } = command
        return { ...rest, type: 'command', ...(input === undefined ? {} : { input: input === null ? null : { ...input, type: 'text' } }) }
      }) }
    }
    case 'config_option_update': return tagged(event)
    case 'user_message': return tagged(event)
    case 'session_info_update': return tagged(event)
    case 'usage_update': return tagged(event)
    case 'notice': return tagged(event)
    case 'compaction_update': return tagged(event)
  }
}
