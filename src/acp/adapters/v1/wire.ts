import type { SessionConfigOption, SessionUpdate, PromptResponse } from '@agentclientprotocol/sdk/unstable'
import type { AgentEvent, ConfigOption, ToolCallContent, ToolCallTerminal } from '../../core/events.ts'
import type { PiAcpAgent } from '../../core/agent.ts'

export function configOption(option: ConfigOption): SessionConfigOption {
  const { configId, ...rest } = option
  return { ...rest, id: configId }
}

export function sessionResponse<T extends { configOptions?: ConfigOption[] | null }>(response: T) {
  const { configOptions, ...rest } = response
  return { ...rest, ...(configOptions === undefined ? {} : { configOptions: configOptions?.map(configOption) ?? null }) }
}

export function promptResponse(result: Awaited<ReturnType<PiAcpAgent['prompt']>>): PromptResponse {
  return { stopReason: result.stopReason, ...(result.usage ? { usage: result.usage } : {}) }
}

function terminalFields(terminal: ToolCallTerminal, id: string, meta?: Record<string, unknown> | null) {
  return {
    ...(terminal.cwd !== undefined ? { content: [{ type: 'terminal' as const, terminalId: id }] } : {}),
    _meta: {
      ...meta,
      ...(terminal.cwd !== undefined ? { terminal_info: { terminal_id: id, cwd: terminal.cwd } } : {}),
      ...(terminal.data ? { terminal_output: { terminal_id: id, data: terminal.data } } : {}),
      ...(terminal.exitCode !== undefined ? { terminal_exit: { terminal_id: id, exit_code: terminal.exitCode, signal: null } } : {})
    }
  }
}

function wireContent(item: ToolCallContent) {
  if (item.type !== 'diff') return item
  const { absolutePath, ...rest } = item
  return rest
}

function tagged<T extends { type: string }>(event: T): Omit<T, 'type'> & { sessionUpdate: T['type'] } {
  const { type, ...rest } = event
  return { ...rest, sessionUpdate: event.type }
}

export function translateUpdate(rawEvent: AgentEvent): SessionUpdate | null {
  const { targetSessionId: _targetSessionId, ...event } = rawEvent
  if (event.type === 'turn_state' || event.type === 'user_message') return null
  if (event.type === 'config_option_update') {
    const { type, configOptions, ...rest } = event
    return { ...rest, sessionUpdate: type, configOptions: configOptions.map(configOption) }
  }
  switch (event.type) {
    case 'user_message_chunk': return tagged(event)
    case 'agent_message_chunk': return tagged(event)
    case 'agent_thought_chunk': return tagged(event)
    case 'tool_call': {
      const { type, terminal, content, ...rest } = event
      return { ...rest, sessionUpdate: type,
        ...(content === undefined ? {} : { content: content.map(wireContent) }),
        ...(terminal ? terminalFields(terminal, event.toolCallId, event._meta) : {}) }
    }
    case 'tool_call_update': {
      // v1 has no native subagent association; the legacy scoped _meta pointers keep working.
      const { type, terminal, content, sessionId, ...rest } = event
      if (sessionId != null && !rawEvent.targetSessionId) {
        const previous = (rest._meta ?? {}) as Record<string, unknown>
        rest._meta = { ...previous, subagent: { ...((previous.subagent as Record<string, unknown>) ?? {}), sessionId } }
      }
      return { ...rest, sessionUpdate: type,
        ...(content === undefined ? {} : { content: content === null ? null : content.map(wireContent) }),
        ...(terminal ? terminalFields(terminal, event.toolCallId, event._meta) : {}) }
    }
    case 'available_commands_update': return tagged(event)
    case 'current_mode_update': return tagged(event)
    case 'session_info_update': return tagged(event)
    case 'usage_update': return tagged(event)
    case 'notice': return tagged(event)
    case 'plan': return tagged(event)
    case 'plan_update': return tagged(event)
    case 'plan_removed': return tagged(event)
    case 'compaction_summary_chunk': return tagged(event)
    case 'compaction_update': return tagged(event)
    case 'tool_call_content_chunk': {
      // Scoped subagent output has no native v1 chunk variant; surface it as a tool update instead of dropping it.
      if (event._meta == null) return null
      return { sessionUpdate: 'tool_call_update', toolCallId: event.toolCallId, content: [wireContent(event.content)], _meta: event._meta }
    }
    case 'subagent': return null // Native v2 subagent association has no v1 variant.
    default: return null // New core events are opt-in on the frozen v1 wire.
  }
}
