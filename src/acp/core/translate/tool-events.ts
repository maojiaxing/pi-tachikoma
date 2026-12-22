import type { AgentEvent, Meta, ToolCallContent, ToolCallLocation, ToolCallTerminal, ToolKind } from '../events.ts'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute, resolve as resolvePath } from 'node:path'
import { bashCommand, bashExitCode, bashOutputDelta, bashResultText, isBashTool } from './bash.ts'
import { toolResultToContent, toolResultToText } from './pi-tools.ts'

type ToolExecutionEvent = Record<string, unknown>

type StreamedToolCall = { id?: unknown; name?: unknown; arguments?: unknown; partialArgs?: unknown }

export type SubagentToolDetails = {
  agentId: string
  sessionFile?: string
  outputFile?: string
  status?: string
  resumed?: boolean
  name?: string
  agentType?: string
  description?: string
  prompt?: string
  error?: string
}

export type WorkflowToolDetails = {
  runId: string
  taskId?: string
  workflowName?: string
  description?: string
  transcriptDir?: string
  status?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Child session id is encoded in pi's `<timestamp>_<sessionId>.jsonl` transcript filename. */
export function subagentSessionIdFromFile(file: string | undefined): string | undefined {
  if (!file) return undefined
  const base = file.replace(/^.*[\\/]/, '').replace(/\.jsonl$/i, '')
  const separator = base.indexOf('_')
  const id = separator >= 0 && separator + 1 < base.length ? base.slice(separator + 1) : base
  return id || undefined
}

/** Reads the stable subagent identity that the Agent tool puts in its result `details`. */
export function subagentDetailsFromResult(value: unknown): SubagentToolDetails | null {
  const outer = isRecord(value) ? value : undefined
  const details = outer && isRecord(outer.details) ? outer.details : undefined
  if (!details) return null
  const legacyAgentId = typeof details.outputFile === 'string'
    ? details.outputFile.replace(/^.*[\\/]/, '').match(/^agent-([a-f0-9]{8})\.output\.md$/)?.[1]
    : undefined
  const agentId = typeof details.agentId === 'string' && details.agentId.trim() ? details.agentId.trim() : legacyAgentId
  if (!agentId) return null
  const string = (key: string): string | undefined => {
    const item = details[key]
    return typeof item === 'string' && item.trim() ? item : undefined
  }
  return {
    agentId,
    sessionFile: string('sessionFile'),
    outputFile: string('outputFile'),
    status: string('status'),
    resumed: details.resumed === true,
    name: string('name'),
    agentType: string('agentType'),
    description: string('description'),
    prompt: string('prompt'),
    error: string('error')
  }
}

/** Reads the stable workflow run identity from a Workflow tool result's `details`. */
export function workflowDetailsFromResult(value: unknown): WorkflowToolDetails | null {
  const outer = isRecord(value) ? value : undefined
  const details = outer && isRecord(outer.details) ? outer.details : undefined
  if (!details) return null
  const runId = typeof details.runId === 'string' && details.runId.trim() ? details.runId.trim() : undefined
  if (!runId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(runId)) return null
  const string = (key: string): string | undefined => {
    const item = details[key]
    return typeof item === 'string' && item.trim() ? item : undefined
  }
  return {
    runId,
    taskId: string('taskId'),
    workflowName: string('workflowName'),
    description: string('description'),
    transcriptDir: string('transcriptDir'),
    status: string('status')
  }
}

/** Parent-scope metadata. Never include `parentToolCallId` here or the parent tool call becomes scoped. */
export function parentSubagentMeta(agentId: string, sessionId: string): Meta {
  return { subagent: { agentId, sessionId } }
}

/** Child-scope metadata: both Sheepcote's legacy pointers and its standard subagent pointer. */
export function childSubagentMeta(parentToolCallId: string, agentId: string, sessionId: string): Meta {
  return { parentToolCallId, subagent: { parentToolCallId, agentId, sessionId } }
}

export function parentSubagentMetaFromResult(value: unknown): Meta | undefined {
  const details = subagentDetailsFromResult(value)
  if (!details) return undefined
  const sessionId = subagentSessionIdFromFile(details.sessionFile) ?? details.agentId
  return parentSubagentMeta(details.agentId, sessionId)
}

export function toToolKind(toolName: string): ToolKind {
  switch (toolName) {
    case 'read':
      return 'read'
    case 'write':
    case 'edit':
      return 'edit'
    case 'bash':
      return 'execute'
    case 'grep':
    case 'find':
    case 'ls':
    case 'rg':
      return 'search'
    case 'trash':
    case 'rm':
      return 'delete'
    case 'mv':
    case 'move':
    case 'rename':
      return 'move'
    case 'fetch':
    case 'web_fetch':
      return 'fetch'
    case 'todo':
      return 'think'
    default:
      return 'other'
  }
}

export function findUniqueLineNumber(text: string, needle: string): number | undefined {
  if (!needle) return undefined

  const first = text.indexOf(needle)
  if (first < 0) return undefined

  const second = text.indexOf(needle, first + needle.length)
  if (second >= 0) return undefined

  let line = 1
  for (let i = 0; i < first; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1
  }
  return line
}

function getToolPath(args: unknown): string | undefined {
  const record = args as { path?: unknown; file_path?: unknown } | null | undefined
  if (typeof record?.path === 'string') return record.path
  if (typeof record?.file_path === 'string') return record.file_path
  return undefined
}

export function getEditOldTexts(args: unknown): string[] {
  const record = args as { oldText?: unknown; newText?: unknown; edits?: unknown } | null | undefined
  const oldTexts: string[] = []

  let edits = record?.edits
  if (typeof edits === 'string') {
    try {
      edits = JSON.parse(edits) as unknown
    } catch {
      edits = undefined
    }
  }

  // Order matters for findUniqueLineNumber (first unique match wins) — keep
  // the legacy extraction order: paired top-level edit, then well-formed edit
  // entries, then an unpaired top-level oldText, then entries whose newText is
  // missing or malformed (tolerated because old texts only feed line-location
  // matching).
  const legacyPaired =
    typeof record?.oldText === 'string' && typeof record?.newText === 'string' ? record.oldText : undefined
  if (legacyPaired !== undefined) oldTexts.push(legacyPaired)
  const malformed: string[] = []
  if (Array.isArray(edits)) {
    for (const edit of edits) {
      const item = edit as { oldText?: unknown; newText?: unknown } | null | undefined
      if (typeof item?.oldText !== 'string') continue
      if (typeof item.newText === 'string') {
        if (!oldTexts.includes(item.oldText)) oldTexts.push(item.oldText)
      } else if (!malformed.includes(item.oldText)) {
        malformed.push(item.oldText)
      }
    }
  }
  if (typeof record?.oldText === 'string' && !oldTexts.includes(record.oldText)) oldTexts.push(record.oldText)
  oldTexts.push(...malformed)

  return oldTexts
}

export function toToolCallLocations(args: unknown, cwd: string, line?: number): ToolCallLocation[] | undefined {
  const path = getToolPath(args)
  if (!path) return undefined

  const resolvedPath = isAbsolute(path) ? path : resolvePath(cwd, path)
  return [{ path: resolvedPath, ...(typeof line === 'number' ? { line } : {}) }]
}

function parsePartialArgs(partialArgs: unknown): unknown {
  const s = String(partialArgs ?? '')
  if (!s) return undefined
  try {
    return JSON.parse(s) as unknown
  } catch {
    return { partialArgs: s }
  }
}

function streamedToolCall(ame: Record<string, unknown>): StreamedToolCall | undefined {
  if (ame.toolCall) return ame.toolCall as StreamedToolCall
  // pi always includes the tool call in the partial assistant message at contentIndex
  const content = (ame.partial as { content?: unknown } | undefined)?.content as
    | { [index: number | string]: unknown }
    | undefined
  return content?.[(ame.contentIndex as number | string | undefined) ?? 0] as StreamedToolCall | undefined
}

/**
 * Projects pi tool events onto ACP tool_call/tool_call_update notifications.
 * Owns the per-session presentation state for the three tool strategies:
 * bash terminal, file diff, and generic tool calls.
 */
export class ToolCallProjector {
  private readonly emit: (update: AgentEvent) => void
  private readonly cwd: string

  // Track tool call statuses and ensure they are monotonic (pending -> in_progress -> completed).
  // Some pi events can arrive out of order (e.g. late toolcall_* deltas after execution starts),
  // and clients may hide progress if we ever downgrade back to `pending`.
  private currentToolCalls = new Map<string, 'pending' | 'in_progress'>()
  private readonly terminalToolCalls = new Set<string>()
  // For ACP diff support: capture file contents before edit/write mutations,
  // then emit ToolCallContent {type:"diff"}.
  private fileSnapshots = new Map<string, { path: string; oldText: string | null }>()
  private fileMutationToolCallIds = new Set<string>()
  private bashToolCallIds = new Set<string>()
  private toolOutputSnapshots = new Map<string, string>()
  private bashOutputSnapshots = new Map<string, string>()

  constructor(opts: { emit: (update: AgentEvent) => void; cwd: string }) {
    this.emit = opts.emit
    this.cwd = opts.cwd
  }

  /** True once a tool call reached a terminal state; later pi events for it are dropped. */
  isTerminal(toolCallId: string): boolean {
    return this.terminalToolCalls.has(toolCallId)
  }

  /** Project a streamed toolcall_start/delta/end assistant message event. */
  onStreamed(ame: Record<string, unknown>): void {
    const toolCall = streamedToolCall(ame)
    const toolCallId = String(toolCall?.id ?? '')
    const toolName = String(toolCall?.name ?? 'tool')

    if (!toolCallId) return
    if (this.terminalToolCalls.has(toolCallId)) return

    const args = toolCall?.arguments
    const rawInput = args && typeof args === 'object' ? args : parsePartialArgs(toolCall?.partialArgs)

    const locations = toToolCallLocations(rawInput, this.cwd)
    const existingStatus = this.currentToolCalls.get(toolCallId)
    // IMPORTANT: never downgrade status (e.g. if we already marked in_progress via tool_execution_start).
    const status = existingStatus ?? 'pending'

    if (isBashTool(toolName)) {
      if (!existingStatus) this.currentToolCalls.set(toolCallId, 'pending')
      this.emitBashToolCall({
        type: existingStatus ? 'tool_call_update' : 'tool_call',
        toolCallId,
        toolName,
        args: rawInput,
        status,
        locations,
        includeTerminal: !existingStatus
      })
    } else if (!existingStatus) {
      this.currentToolCalls.set(toolCallId, 'pending')
      this.emit({
        type: 'tool_call',
        toolCallId,
        title: toolName,
        name: toolName,
        kind: toToolKind(toolName),
        status,
        locations,
        rawInput
      })
    } else {
      // Best-effort: keep rawInput updated while args are streaming.
      // Keep the existing status (pending or in_progress).
      this.emit({
        type: 'tool_call_update',
        toolCallId,
        status,
        locations,
        rawInput
      })
    }
  }

  /** Project a tool_execution_start event. */
  onStart(ev: ToolExecutionEvent): void {
    const toolCallId = String(ev.toolCallId ?? randomUUID())
    const toolName = String(ev.toolName ?? 'tool')
    const args = ev.args
    let line: number | undefined

    if (isBashTool(toolName)) {
      const locations = toToolCallLocations(args, this.cwd)
      const existingStatus = this.currentToolCalls.get(toolCallId)
      this.currentToolCalls.set(toolCallId, 'in_progress')
      this.emitBashToolCall({
        type: existingStatus ? 'tool_call_update' : 'tool_call',
        toolCallId,
        toolName,
        args,
        status: 'in_progress',
        locations,
        includeTerminal: !existingStatus
      })
      return
    }

    // Capture pre-mutation file contents so we can emit a structured ACP diff.
    const isFileMutation = toolName === 'edit' || toolName === 'write'
    let snapshotOldText: string | null | undefined
    if (isFileMutation) {
      this.fileMutationToolCallIds.add(toolCallId)
      const p = getToolPath(args)
      if (p) {
        try {
          const abs = isAbsolute(p) ? p : resolvePath(this.cwd, p)
          snapshotOldText = readFileSync(abs, 'utf8')
          this.fileSnapshots.set(toolCallId, { path: p, oldText: snapshotOldText })

          if (toolName === 'edit') {
            for (const needle of getEditOldTexts(args)) {
              line = findUniqueLineNumber(snapshotOldText, needle)
              if (typeof line === 'number') break
            }
          }
        } catch {
          snapshotOldText = null
          this.fileSnapshots.set(toolCallId, { path: p, oldText: null })
        }
      }
    }

    const locations = toToolCallLocations(args, this.cwd, line)

    // If we already surfaced the tool call while the model streamed it, just transition.
    if (!this.currentToolCalls.has(toolCallId)) {
      this.currentToolCalls.set(toolCallId, 'in_progress')
      this.emit({
        type: 'tool_call',
        toolCallId,
        title: toolName,
        name: toolName,
        kind: toToolKind(toolName),
        status: 'in_progress',
        locations,
        rawInput: args
      })
    } else {
      this.currentToolCalls.set(toolCallId, 'in_progress')
      this.emit({
        type: 'tool_call_update',
        toolCallId,
        status: 'in_progress',
        locations,
        rawInput: args
      })
    }
  }

  /** Project a tool_execution_update event. */
  onUpdate(ev: ToolExecutionEvent): void {
    const toolCallId = String(ev.toolCallId ?? '')
    if (!toolCallId) return

    const partial = ev.partialResult
    if (this.bashToolCallIds.has(toolCallId)) {
      this.emitBashOutputUpdate({ toolCallId, status: 'in_progress', result: partial })
      return
    }

    const meta = parentSubagentMetaFromResult(partial)
    const output = toolResultToText(partial)
    const previous = this.toolOutputSnapshots.get(toolCallId) ?? ''
    const delta = output.startsWith(previous) ? output.slice(previous.length) : output
    this.toolOutputSnapshots.set(toolCallId, output)
    if (delta) this.emit({ type: 'tool_call_content_chunk', toolCallId, content: { type: 'content', content: { type: 'text', text: delta } }, ...(meta ? { _meta: meta } : {}) })

    const content = this.fileMutationToolCallIds.has(toolCallId) ? [] : toolResultToContent(partial)

    this.emit({
      type: 'tool_call_update',
      toolCallId,
      status: 'in_progress',
      content: content.length ? content : undefined,
      ...(this.fileMutationToolCallIds.has(toolCallId) ? {} : { rawOutput: partial }),
      ...(meta ? { _meta: meta } : {})
    })
  }

  /** Project a tool_execution_end event. */
  onEnd(ev: ToolExecutionEvent): void {
    const toolCallId = String(ev.toolCallId ?? '')
    if (!toolCallId) return

    const result = ev.result
    const isError = Boolean(ev.isError)
    if (this.bashToolCallIds.has(toolCallId)) {
      this.emitBashOutputUpdate({
        toolCallId,
        status: isError ? 'failed' : 'completed',
        result,
        isError
      })
      this.cleanupToolCall(toolCallId)
      return
    }

    const snapshot = this.fileSnapshots.get(toolCallId)
    let content: ToolCallContent[] | undefined
    let hasStructuredDiff = false

    if (!isError && snapshot) {
      try {
        const abs = isAbsolute(snapshot.path) ? snapshot.path : resolvePath(this.cwd, snapshot.path)
        const newText = readFileSync(abs, 'utf8')
        if (snapshot.oldText === null || newText !== snapshot.oldText) {
          hasStructuredDiff = true
          content = [
            {
              type: 'diff',
              path: snapshot.path,
              ...(isAbsolute(snapshot.path) ? {} : { absolutePath: abs }),
              oldText: snapshot.oldText,
              newText
            }
          ]
        }
      } catch {
        // ignore; fall back to text only
      }
    }

    if (!content && !hasStructuredDiff) {
      const resultContent = toolResultToContent(result)
      if (resultContent.length) content = resultContent
    }

    const meta = parentSubagentMetaFromResult(result)
    this.emit({
      type: 'tool_call_update',
      toolCallId,
      status: isError ? 'failed' : 'completed',
      content,
      ...(hasStructuredDiff ? {} : { rawOutput: result }),
      ...(meta ? { _meta: meta } : {})
    })

    this.cleanupToolCall(toolCallId)
  }

  /** Fail every tool call that has not reached a terminal state (turn cancelled, process gone). */
  failOutstanding(message: string): void {
    for (const toolCallId of this.currentToolCalls.keys()) {
      this.emit({
        type: 'tool_call_update',
        toolCallId,
        status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: message } }],
        ...(this.bashToolCallIds.has(toolCallId) ? { terminal: { exitCode: 1 } } : {})
      })
      this.cleanupToolCall(toolCallId)
    }
  }

  private emitBashToolCall(params: {
    type: 'tool_call' | 'tool_call_update'
    toolCallId: string
    toolName: string
    args: unknown
    status: 'pending' | 'in_progress'
    locations?: ToolCallLocation[]
    includeTerminal: boolean
  }): void {
    this.bashToolCallIds.add(params.toolCallId)
    this.emit({
      type: params.type,
      toolCallId: params.toolCallId,
      title: bashCommand(params.args) ?? params.toolName,
      name: params.toolName,
      kind: 'execute',
      status: params.status,
      locations: params.locations,
      ...(params.includeTerminal ? { terminal: { cwd: this.cwd } } : {})
    })
  }

  private emitBashOutputUpdate(params: {
    toolCallId: string
    status: 'in_progress' | 'completed' | 'failed'
    result: unknown
    isError?: boolean
  }): void {
    const text = bashResultText(params.result)
    const previous = this.bashOutputSnapshots.get(params.toolCallId) ?? ''
    const delta = bashOutputDelta(previous, text)
    this.bashOutputSnapshots.set(params.toolCallId, text)

    const terminal: ToolCallTerminal = {
      ...(delta ? { data: delta } : {}),
      ...(params.status === 'completed' || params.status === 'failed'
        ? { exitCode: bashExitCode(params.result, Boolean(params.isError)) }
        : {})
    }

    this.emit({
      type: 'tool_call_update',
      toolCallId: params.toolCallId,
      status: params.status,
      ...(params.status !== 'in_progress' ? { rawOutput: params.result } : {}),
      ...(Object.keys(terminal).length ? { terminal } : {})
    })
  }

  private cleanupToolCall(toolCallId: string): void {
    this.terminalToolCalls.add(toolCallId)
    this.currentToolCalls.delete(toolCallId)
    this.fileSnapshots.delete(toolCallId)
    this.fileMutationToolCallIds.delete(toolCallId)
    this.bashToolCallIds.delete(toolCallId)
    this.bashOutputSnapshots.delete(toolCallId)
    this.toolOutputSnapshots.delete(toolCallId)
  }
}
