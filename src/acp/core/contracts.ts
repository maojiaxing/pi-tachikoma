import type { AgentEvent, EventStopReason, EventUsage, Meta } from './events.ts'

/** Protocol-neutral error mapped to JSON-RPC RequestError at the adapter boundary. */
export class AgentError extends Error {
  readonly code: number
  readonly data?: unknown

  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.name = 'AgentError'
    this.code = code
    this.data = data
  }

  static invalidParams(data?: unknown, additionalMessage?: string): AgentError {
    return new AgentError(-32602, `Invalid params${additionalMessage ? `: ${additionalMessage}` : ''}`, data)
  }

  static internalError(data?: unknown, additionalMessage?: string): AgentError {
    return new AgentError(-32603, `Internal error${additionalMessage ? `: ${additionalMessage}` : ''}`, data)
  }

  static authRequired(data?: unknown, additionalMessage?: string): AgentError {
    return new AgentError(-32000, `Authentication required${additionalMessage ? `: ${additionalMessage}` : ''}`, data)
  }
}

export type AgentInfo = {
  name: string
  title: string
  version: string
}

export type ClientCapabilities = {
  auth?: { terminal?: boolean | null } | null
  elicitation?: { form?: Record<string, unknown> | null; url?: Record<string, unknown> | null } | null
  session?: { notices?: Record<string, unknown> | null; compaction?: Record<string, unknown> | null } | null
  _meta?: Meta
  [key: string]: unknown
}

export type McpServerStdio = {
  name: string
  command: string
  args: string[]
  env: Array<{ name: string; value: string }>
  _meta?: Meta
}

export type McpServerHttp = {
  type: 'http'
  name: string
  url: string
  headers: Array<{ name: string; value: string }>
  _meta?: Meta
}

export type McpServerAcp = { type: 'acp'; name: string; serverId: string }

export type McpBinding = {
  endpoints: Map<string, Pick<McpServerHttp, 'url' | 'headers'>>
  signal: AbortSignal
  revoke(): void
}

export type BindMcp = (servers: McpServerAcp[]) => Promise<McpBinding>

export type McpServer =
  | McpServerStdio
  | McpServerHttp
  | McpServerAcp
  | ({ type: string; name: string } & Record<string, unknown>)

export type PromptResponse = {
  stopReason: EventStopReason
  usage?: EventUsage
}

export type PromptResult = PromptResponse & {
  userMessageId: string
}

export type SessionInfo = {
  sessionId: string
  cwd: string
  title?: string | null
  updatedAt?: string | null
  _meta?: Meta
}

export type PermissionOption = {
  optionId: string
  name: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
  _meta?: Meta
}

export type PermissionRequest = {
  sessionId: string
  toolCall: Omit<Extract<AgentEvent, { type: 'tool_call_update' }>, 'type'>
  options: PermissionOption[]
  _meta?: Meta
}

export type PermissionResponse = {
  outcome: { outcome: 'cancelled' } | { outcome: 'selected'; optionId: string }
  _meta?: Meta
}

export type ElicitationPropertySchema = {
  type: 'string'
  title?: string
  description?: string
  default?: string
  enum?: string[]
}

export type ElicitationRequest = {
  sessionId: string
  mode: 'form'
  message: string
  requestedSchema: {
    type: 'object'
    properties: Record<string, ElicitationPropertySchema>
    required?: string[]
  }
  _meta?: Meta
}

export type ElicitationResponse =
  | { action: 'accept'; content?: Record<string, unknown> | null; _meta?: Meta }
  | { action: 'decline'; _meta?: Meta }
  | { action: 'cancel'; _meta?: Meta }
  | { action: string; [key: string]: unknown }

export type AcpClient = {
  signal: AbortSignal
  sessionUpdate(params: { sessionId: string; update: AgentEvent }): Promise<void>
  requestPermission(params: PermissionRequest): Promise<PermissionResponse>
  createElicitation(params: ElicitationRequest): Promise<ElicitationResponse>
}
