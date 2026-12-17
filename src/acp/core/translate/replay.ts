import type { AgentEvent, ToolCallContent } from '../events.ts'
import { customMessageUpdates } from './custom-messages.ts'
import { normalizePiAssistantText, normalizePiMessageText, normalizePiThoughtText } from './pi-messages.ts'
import { bashCommand, bashExitCode, bashResultText, isBashTool } from './bash.ts'
import { toToolKind } from './tool-events.ts'

export type ReplayOptions = {
  /** Allocates the stable ACP message id for user/assistant messages (must be
   * called exactly once per such message, even when it emits no update). */
  nextMessageId: (message: unknown) => string
  /** Rich content projection for non-bash tool results. */
  richToolContent: (result: unknown) => ToolCallContent[]
  cwd: string
}

/**
 * Translates one stored pi session message into ACP session updates (replay path
 * for session/load). Shares the shape helpers with the live event path in
 * session.ts: bash terminals via translate/bash.ts, content via richToolContent.
 */
export function piMessageToUpdates(message: unknown, opts: ReplayOptions): AgentEvent[] {
  const m = message as any
  const role = String(m?.role ?? '')

  if (role === 'user') {
    const messageId = opts.nextMessageId(message)
    const text = normalizePiMessageText(m?.content)
    if (!text) return []
    return [
      {
        type: 'user_message_chunk',
        messageId,
        content: { type: 'text', text }
      }
    ]
  }

  if (role === 'assistant') {
    const messageId = opts.nextMessageId(message)
    const updates: AgentEvent[] = []
    const thinking = normalizePiThoughtText(m?.content)
    if (thinking) {
      updates.push({
        type: 'agent_thought_chunk',
        messageId: `${messageId}:thought`,
        content: { type: 'text', text: thinking }
      })
    }
    const text = normalizePiAssistantText(m?.content)
    if (text) {
      updates.push({
        type: 'agent_message_chunk',
        messageId,
        content: { type: 'text', text }
      })
    }
    return updates
  }

  if (role === 'custom') {
    return customMessageUpdates(m)
  }

  if (role === 'toolResult') {
    const toolName = String(m?.toolName ?? 'tool')
    const toolCallId = String(m?.toolCallId ?? crypto.randomUUID())
    const isError = Boolean(m?.isError)
    const status = isError ? ('failed' as const) : ('completed' as const)

    if (isBashTool(toolName)) {
      const text = bashResultText(m)
      return [
        {
          type: 'tool_call',
          toolCallId,
          title: bashCommand(m) ?? toolName,
          name: toolName,
          kind: 'execute',
          status,
          terminal: { cwd: opts.cwd }
        },
        {
          type: 'tool_call_update',
          toolCallId,
          status,
          rawOutput: m,
          terminal: {
            ...(text ? { data: text } : {}),
            exitCode: bashExitCode(m, isError)
          }
        }
      ]
    }

    // Create a synthetic ACP tool call to render historic tool usage.
    const content = opts.richToolContent(m)
    return [
      {
        type: 'tool_call',
        toolCallId,
        title: toolName,
        name: toolName,
        kind: toToolKind(toolName),
        status,
        rawInput: null,
        rawOutput: m
      },
      {
        type: 'tool_call_update',
        toolCallId,
        status,
        content: content.length ? content : null,
        rawOutput: m
      }
    ]
  }

  return []
}
