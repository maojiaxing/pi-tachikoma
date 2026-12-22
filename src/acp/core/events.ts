/** Protocol-neutral ACP core events and content types (no SDK dependency). */

export type Meta = Record<string, unknown> | null

type Annotations = {
  audience?: Array<'user' | 'assistant'> | null
  lastModified?: string | null
  priority?: number | null
  _meta?: Meta
}

export type ContentBlock =
  | { type: 'text'; text: string; annotations?: Annotations | null; _meta?: Meta }
  | { type: 'image'; data: string; mimeType: string; uri?: string | null; annotations?: Annotations | null; _meta?: Meta }
  | { type: 'audio'; data: string; mimeType: string; annotations?: Annotations | null; _meta?: Meta }
  | {
      type: 'resource_link'
      uri: string
      name: string
      title?: string | null
      description?: string | null
      mimeType?: string | null
      size?: number | null
      annotations?: Annotations | null
      _meta?: Meta
    }
  | {
      type: 'resource'
      resource:
        | { uri: string; text: string; mimeType?: string | null; _meta?: Meta }
        | { uri: string; blob: string; mimeType?: string | null; _meta?: Meta }
      annotations?: Annotations | null
      _meta?: Meta
    }

export type ToolKind =
  | 'read'
  | 'edit'
  | 'delete'
  | 'move'
  | 'search'
  | 'execute'
  | 'think'
  | 'fetch'
  | 'switch_mode'
  | 'other'

type ToolCallStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

export type ToolCallLocation = {
  path: string
  line?: number | null
  _meta?: Meta
}

export type ToolCallContent =
  | { type: 'content'; content: ContentBlock; _meta?: Meta }
  | { type: 'diff'; path: string; absolutePath?: string; oldText?: string | null; newText: string; _meta?: Meta }
  | { type: 'terminal'; terminalId: string; _meta?: Meta }

/** Scoped bash terminal metadata mapped at the v1/v2 adapter boundary. */
export type ToolCallTerminal = {
  cwd?: string
  data?: string
  exitCode?: number
}

export type AvailableCommand = {
  name: string
  description: string
  input?: { hint: string; _meta?: Meta } | null
  _meta?: Meta
}

export type ConfigOptionSelectOption = {
  value: string
  name: string
  description?: string | null
  _meta?: Meta
}

export type ConfigOption = {
  type: 'select'
  configId: string
  name: string
  description?: string | null
  category?: string | null
  currentValue: string
  options: ConfigOptionSelectOption[]
  _meta?: Meta
}

export type EventUsage = {
  totalTokens: number
  inputTokens: number
  outputTokens: number
}

export type EventError = {
  code: number
  message: string
  data?: unknown
}

export type BackgroundWorkItem =
  | { type: 'subagent'; sessionId: string; _meta?: Meta }
  | { type: 'tool_call'; toolCallId: string; _meta?: Meta }

export type SubagentCapabilities = {
  cancel?: Record<string, unknown> | null
  _meta?: Meta
}

export type EventStopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled'
/** State-update stop reasons also cover a failed background/subagent run. */
export type TurnStopReason = EventStopReason | 'error'

type PlannerEntry = {
  content: string
  priority: 'high' | 'medium' | 'low'
  status: 'pending' | 'in_progress' | 'completed'
  _meta?: Meta
}

type AgentEventPayload =
  | { type: 'user_message_chunk'; content: ContentBlock; messageId?: string | null; _meta?: Meta }
  | { type: 'agent_message_chunk'; content: ContentBlock; messageId?: string | null; _meta?: Meta }
  | { type: 'agent_thought_chunk'; content: ContentBlock; messageId?: string | null; _meta?: Meta }
  | { type: 'agent_message'; messageId: string; content?: ContentBlock[] | null; _meta?: Meta }
  | { type: 'agent_thought'; messageId: string; content?: ContentBlock[] | null; _meta?: Meta }
  | { type: 'tool_call_content_chunk'; toolCallId: string; content: ToolCallContent; _meta?: Meta }
  | { type: 'user_message'; messageId: string; content?: ContentBlock[] | null; _meta?: Meta }
  | {
      type: 'session_message'
      messageId: string
      senderSessionId?: string | null
      recipientSessionId?: string | null
      senderMessageId?: string | null
      recipientMessageId?: string | null
      content?: ContentBlock[] | null
      _meta?: Meta
    }
  | { type: 'session_message_chunk'; messageId: string; content: ContentBlock; _meta?: Meta }
  | { type: 'turn_state'; state: 'running'; background?: BackgroundWorkItem[]; _meta?: Meta }
  | {
      type: 'turn_state'
      state: 'idle'
      stopReason?: TurnStopReason | null
      error?: EventError | null
      background?: BackgroundWorkItem[]
      usage?: EventUsage | null
      _meta?: Meta
    }
  | {
      type: 'tool_call'
      toolCallId: string
      title: string
      name?: string | null
      kind?: ToolKind
      status?: ToolCallStatus
      content?: ToolCallContent[]
      locations?: ToolCallLocation[]
      rawInput?: unknown
      rawOutput?: unknown
      terminal?: ToolCallTerminal
      /** Reports the linked child subagent session (v2 SessionReference association). */
      sessionId?: string
      _meta?: Meta
    }
  | {
      type: 'tool_call_update'
      toolCallId: string
      title?: string | null
      name?: string | null
      kind?: ToolKind | null
      status?: ToolCallStatus | null
      content?: ToolCallContent[] | null
      locations?: ToolCallLocation[] | null
      rawInput?: unknown
      rawOutput?: unknown
      terminal?: ToolCallTerminal
      /** Reports or clears the linked child subagent session (core camelCase, never null). */
      sessionId?: string | null
      _meta?: Meta
    }
  | {
      type: 'subagent'
      sessionId: string
      title?: string | null
      description?: string | null
      cwd?: string | null
      additionalDirectories?: string[] | null
      capabilities?: SubagentCapabilities | null
      state?: 'running' | 'idle' | null
      stopReason?: TurnStopReason | null
      error?: EventError | null
      background?: BackgroundWorkItem[]
      _meta?: Meta
    }
  | { type: 'plan'; entries: PlannerEntry[]; _meta?: Meta }
  | {
      type: 'plan_update'
      plan:
        | { type: 'items'; planId: string; entries: PlannerEntry[]; _meta?: Meta }
        | { type: 'markdown'; planId: string; content: string; path?: string | null; _meta?: Meta }
      _meta?: Meta
    }
  | { type: 'plan_removed'; planId: string; _meta?: Meta }
  | { type: 'replay_complete'; _meta?: Meta }
  | { type: 'available_commands_update'; availableCommands: AvailableCommand[]; _meta?: Meta }
  | { type: 'current_mode_update'; currentModeId: string; _meta?: Meta }
  | { type: 'config_option_update'; configOptions: ConfigOption[]; _meta?: Meta }
  | { type: 'session_info_update'; title?: string | null; updatedAt?: string | null; _meta?: Meta }
  | {
      type: 'usage_update'
      used: number
      size: number
      cost?: { amount: number; currency: string; _meta?: Meta } | null
      _meta?: Meta
    }
  | {
      type: 'notice'
      severity: 'info' | 'warning' | 'error'
      title: string
      description?: string | null
      _meta?: Meta
    }
  | {
      type: 'compaction_update'
      compactionId: string
      status: 'in_progress' | 'completed' | 'failed' | 'cancelled'
      summary?: ContentBlock[] | null
      error?: string | null
      _meta?: Meta
    }
  | {
      type: 'compaction_summary_chunk'
      compactionId: string
      content: ContentBlock
      _meta?: Meta
    }

/** Core event routed to the enclosing root session, or `targetSessionId` on ACP v2. */
export type AgentEvent = AgentEventPayload extends infer T ? T & { targetSessionId?: string } : never
