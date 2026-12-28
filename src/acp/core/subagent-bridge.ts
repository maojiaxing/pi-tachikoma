import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync, watch } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { writeJsonAtomic } from './session-store.ts'
import type { AgentEvent, BackgroundWorkItem, EventError, Meta, ToolCallContent, TurnStopReason } from './events.ts'
import { piMessageToUpdates } from './translate/replay.ts'
import { normalizePiMessageText } from './translate/pi-messages.ts'
import { toolResultToContent } from './translate/pi-tools.ts'
import {
  childSubagentMeta,
  parentSubagentMeta,
  subagentDetailsFromResult,
  subagentSessionIdFromFile,
  workflowDetailsFromResult
} from './translate/tool-events.ts'
import { MessageIds } from './translate/message-id.ts'

export type SubagentState = 'starting' | 'running' | 'idle' | 'interrupted' | 'completed' | 'failed' | 'stopped'

export type SubagentStateSnapshot =
  | { state: 'running'; background?: BackgroundWorkItem[] }
  | { state: 'idle'; stopReason?: TurnStopReason; error?: EventError; background?: BackgroundWorkItem[] }

export type SubagentInfo = {
  agentId: string
  sessionId: string
  parentSessionId: string
  cwd: string
  sessionFile: string | null
  model?: string
  thinkingLevel?: string
  live: boolean
  canCancel: boolean
  state: SubagentStateSnapshot
}

export type SubagentCancelTarget = {
  agentId: string
  sessionId: string
  metaFile: string
}

type WorktreeSummary = {
  path: string
  branch?: string
  state?: string
}

type SubagentScope = { root: string; directory: string; parentPiId: string }

type Descriptor = {
  agentId: string
  sessionId: string
  parentSessionId: string
  parentToolCallId?: string
  parentContent?: ToolCallContent[] | null
  depth: number
  scope: SubagentScope
  sessionFile: string | null
  metaFile: string
  cwd: string
  name?: string
  definitionName?: string
  description?: string
  model?: string
  thinkingLevel?: string
  kind?: string
  backend?: string
  worktree?: WorktreeSummary
  workflowRunId?: string
  runId?: string
  terminal: boolean
  converged: boolean
  resultStatus: SubagentState | null
  metaState: SubagentState | null
  foreground: boolean
  startAtEnd: boolean
  cancelled: boolean
  announcedSessionId?: string
  lastDeclaredSignature?: string
  dispatchedPrompt?: string
  dispatchedPromptSent: boolean
  runSeq: number
  resultMessageSentRun: number
  reportedChildBackground: boolean
  finalStopReason?: TurnStopReason
  finalError?: EventError
  error?: string
  offset: number
  partial: Buffer
  ids: MessageIds
  skipFirstUser: boolean
  lastText: string
  watcher?: ReturnType<typeof watch>
  metaWatcher?: ReturnType<typeof watch>
  timer?: ReturnType<typeof setInterval>
  children: Map<string, Descriptor>
}

type WorkflowTracker = {
  runId: string
  parentToolCallId: string
  scope: SubagentScope
  runFile: string
  agentsDir: string
  finished: boolean
  backgroundChanged?: boolean
  timer?: ReturnType<typeof setInterval>
  children: Map<string, Descriptor>
}

type BridgeOptions = {
  parentSessionId?: string
  parentSessionFile: string | null
  parentCwd?: string
  emit: (update: AgentEvent) => void
  isReplaying?: () => boolean
  onBackgroundFinished?: () => void
  onCancelSubagent?: (target: SubagentCancelTarget) => Promise<void> | void
}

const POLL_MS = 100
const MAX_SUBAGENT_DEPTH = 8
const TERMINAL_STATES = new Set<SubagentState>(['completed', 'failed', 'stopped'])
const TERMINAL_WORKFLOW_STATES = new Set(['completed', 'failed', 'stopped'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function isTerminalSubagentState(state: SubagentState | null): boolean {
  return state !== null && TERMINAL_STATES.has(state)
}

function within(base: string, path: string): boolean {
  const rel = relative(resolve(base), resolve(path))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** Symlinks inside the owned subtree never widen where a child transcript may be read. */
function noLinksWithin(base: string, path: string): boolean {
  try {
    if (lstatSync(base, { throwIfNoEntry: false })?.isSymbolicLink()) return false
    const rel = relative(resolve(base), resolve(path))
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false
    let current = resolve(base)
    for (const segment of rel.split(sep)) {
      current = join(current, segment)
      const stat = lstatSync(current, { throwIfNoEntry: false })
      if (!stat) return true
      if (stat.isSymbolicLink()) return false
    }
    return true
  } catch { return false }
}

export function readPiSessionFileHeader(file: string): { sessionId: string; cwd: string } | null {
  try {
    const fd = openSync(file, 'r')
    try {
      const buf = Buffer.alloc(64 * 1024)
      const n = readSync(fd, buf, 0, buf.length, 0)
      if (n <= 0) return null
      const line = buf.subarray(0, n).toString('utf8').split(/\r?\n/)[0]
      if (!line) return null
      const value = JSON.parse(line) as unknown
      if (!isRecord(value) || value.type !== 'session') return null
      const sessionId = text(value.id)
      const cwd = text(value.cwd)
      return sessionId && cwd ? { sessionId, cwd } : null
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
}

function subagentScope(parentSessionFile: string | null): SubagentScope | null {
  if (!parentSessionFile) return null
  const parent = resolve(parentSessionFile)
  const header = readPiSessionFileHeader(parent)
  if (!header || !/^[\w-]+$/.test(header.sessionId)) return null
  const root = join(dirname(parent), 'subagents')
  const directory = join(root, header.sessionId)
  if (existsSync(root)) {
    const stat = lstatSync(root, { throwIfNoEntry: false })
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return null
  }
  return { root, directory, parentPiId: header.sessionId }
}

function workflowScope(parentSessionFile: string | null, runId: string): { scope: SubagentScope; runFile: string; agentsDir: string } | null {
  if (!parentSessionFile || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(runId)) return null
  const parent = resolve(parentSessionFile)
  const header = readPiSessionFileHeader(parent)
  if (!header || !/^[\w-]+$/.test(header.sessionId)) return null
  const root = join(dirname(parent), 'workflows')
  if (existsSync(root)) {
    const stat = lstatSync(root, { throwIfNoEntry: false })
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return null
  }
  const runDir = join(root, header.sessionId, runId)
  const agentsDir = join(runDir, 'agents')
  const runFile = join(runDir, 'run.json')
  if (!noLinksWithin(root, runDir) || !noLinksWithin(root, agentsDir)) return null
  return { scope: { root, directory: agentsDir, parentPiId: header.sessionId }, runFile, agentsDir }
}

function validatedChildFile(scope: SubagentScope, candidate: unknown): { file: string; sessionId: string } | null {
  if (typeof candidate !== 'string' || !candidate.trim()) return null
  const file = resolve(candidate)
  if (!within(scope.directory, file) || dirname(file) !== scope.directory) return null
  if (!basename(file).endsWith('.jsonl')) return null
  if (!noLinksWithin(scope.root, file)) return null
  const sessionId = subagentSessionIdFromFile(file)
  if (!sessionId) return null
  if (existsSync(file)) {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat || !stat.isFile() || stat.isSymbolicLink()) return null
    const header = readPiSessionFileHeader(file)
    if (!header || header.sessionId !== sessionId) return null
  }
  return { file, sessionId }
}

type MetaRecord = {
  state: SubagentState | null
  runId?: string
  cancelledByParent?: boolean
  sessionFile?: string
  error?: string
  name?: string
  definitionName?: string
  description?: string
  cwd?: string
  model?: string
  thinkingLevel?: string
  kind?: string
  backend?: string
  foreground?: boolean
  stoppedByUser?: boolean
  worktree?: WorktreeSummary
}

function parseWorktree(value: unknown): WorktreeSummary | undefined {
  if (!isRecord(value)) return undefined
  const path = text(value.path)
  if (!path || !isAbsolute(path)) return undefined
  const branch = text(value.branch)
  const state = text(value.state)
  return { path, ...(branch ? { branch } : {}), ...(state ? { state } : {}) }
}

function readMeta(file: string, agentId: string, scope: SubagentScope): MetaRecord | null {
  try {
    if (!noLinksWithin(scope.root, file)) return null
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (!isRecord(parsed) || parsed.id !== agentId) return null
    if (typeof parsed.directory !== 'string' || resolve(parsed.directory) !== resolve(scope.directory)) return null
    const expectedOutput = join(scope.directory, `agent-${agentId}.output.md`)
    if (typeof parsed.outputFile !== 'string' || resolve(parsed.outputFile) !== resolve(expectedOutput)) return null
    const state = typeof parsed.state === 'string' && ['starting', 'running', 'idle', 'interrupted', 'completed', 'failed', 'stopped'].includes(parsed.state)
      ? (parsed.state as SubagentState)
      : null
    const worktree = parseWorktree(parsed.worktree)
    const rawCwd = text(parsed.cwd)
    const cwd = rawCwd && isAbsolute(rawCwd) ? rawCwd : worktree?.path
    return {
      state,
      ...(typeof parsed.sessionFile === 'string' ? { sessionFile: parsed.sessionFile } : {}),
      ...(text(parsed.error) ? { error: text(parsed.error) } : {}),
      ...(text(parsed.name) ? { name: text(parsed.name) } : {}),
      ...(text(parsed.definitionName) ? { definitionName: text(parsed.definitionName) } : {}),
      ...(text(parsed.description) ? { description: text(parsed.description) } : {}),
      ...(cwd ? { cwd } : {}),
      ...(text(parsed.model) ? { model: text(parsed.model) } : {}),
      ...(text(parsed.thinkingLevel) ? { thinkingLevel: text(parsed.thinkingLevel) } : {}),
      ...(text(parsed.kind) ? { kind: text(parsed.kind) } : {}),
      ...(text(parsed.backend) ? { backend: text(parsed.backend) } : {}),
      ...(typeof parsed.foreground === 'boolean' ? { foreground: parsed.foreground } : {}),
      runId: text(parsed.runId),
      ...(parsed.stoppedByUser === true ? { stoppedByUser: true } : {}),
      ...(parsed.cancelledByParent === true ? { cancelledByParent: true } : {}),
      ...(worktree ? { worktree } : {})
    }
  } catch {
    return null
  }
}

function readWorkflowState(runFile: string, scope: SubagentScope): string | null {
  try {
    if (!noLinksWithin(scope.root, runFile) || !existsSync(runFile)) return null
    const parsed = JSON.parse(readFileSync(runFile, 'utf8')) as unknown
    return isRecord(parsed) && typeof parsed.state === 'string' ? parsed.state : null
  } catch {
    return null
  }
}

export type ChildArtifact = {
  agentId: string
  runId?: string
  cancelledByParent?: boolean
  sessionId: string
  sessionFile: string | null
  metaFile: string
  cwd: string
  state: SubagentState | null
  error?: string
  name?: string
  definitionName?: string
  description?: string
  model?: string
  thinkingLevel?: string
  kind?: string
  backend?: string
  foreground?: boolean
  stoppedByUser?: boolean
  worktree?: WorktreeSummary
}

function resolveArtifactInScope(
  scope: SubagentScope,
  agentId: string,
  options: { sessionFile?: unknown } = {}
): ChildArtifact | null {
  if (!/^[a-f0-9]{8}$/.test(agentId)) return null
  const metaFile = join(scope.directory, `agent-${agentId}.meta.json`)
  const meta = readMeta(metaFile, agentId, scope)
  const candidates = [options.sessionFile, meta?.sessionFile]
  let resolved: { file: string; sessionId: string } | null = null
  for (const candidate of candidates) {
    resolved = validatedChildFile(scope, candidate)
    if (resolved) break
  }
  const sessionFile = resolved?.file ?? null
  let cwd = ''
  if (sessionFile && existsSync(sessionFile)) cwd = readPiSessionFileHeader(sessionFile)?.cwd ?? ''
  if (!cwd && meta?.cwd) cwd = meta.cwd
  return {
    agentId,
    sessionId: resolved?.sessionId ?? agentId,
    sessionFile,
    metaFile,
    cwd,
    state: meta?.state ?? null,
    ...(meta?.error ? { error: meta.error } : {}),
    ...(meta?.name ? { name: meta.name } : {}),
    ...(meta?.definitionName ? { definitionName: meta.definitionName } : {}),
    ...(meta?.description ? { description: meta.description } : {}),
    ...(meta?.model ? { model: meta.model } : {}),
    ...(meta?.thinkingLevel ? { thinkingLevel: meta.thinkingLevel } : {}),
    ...(meta?.kind ? { kind: meta.kind } : {}),
    ...(meta?.backend ? { backend: meta.backend } : {}),
    ...(meta?.foreground !== undefined ? { foreground: meta.foreground } : {}),
    ...(meta?.runId ? { runId: meta.runId } : {}),
    ...(meta?.stoppedByUser ? { stoppedByUser: true } : {}),
    ...(meta?.cancelledByParent ? { cancelledByParent: true } : {}),
    ...(meta?.worktree ? { worktree: meta.worktree } : {})
  }
}

/** Resolves a child transcript from parent-recorded details or the child metadata, never outside the owned subtree. */
export function resolveChildArtifact(
  parentSessionFile: string | null,
  agentId: string,
  options: { sessionFile?: unknown } = {}
): ChildArtifact | null {
  const scope = subagentScope(parentSessionFile)
  if (!scope) return null
  return resolveArtifactInScope(scope, agentId, options)
}

/** Reads a child transcript as scoped ACP updates. Used for replay; live tailing shares the same translator. */
export function childHistoryUpdates(
  child: ChildArtifact,
  parentToolCallId: string,
  options: { skipFirstUser?: boolean } = {}
): AgentEvent[] {
  if (!child.sessionFile || !existsSync(child.sessionFile)) return []
  let raw: string
  try { raw = readFileSync(child.sessionFile, 'utf8') } catch { return [] }
  const ids = new MessageIds(`pi-acp:sub:${child.agentId}`)
  return translateChildHistory(child, parentToolCallId, raw, ids, options.skipFirstUser ?? true)
}

function entryMessage(entry: unknown): Record<string, unknown> | null {
  if (!isRecord(entry)) return null
  if (entry.type === 'message' && isRecord(entry.message)) return entry.message
  if (entry.type === 'custom_message') return { ...entry, role: 'custom' }
  return null
}

function scopeMeta(parentToolCallId: string | undefined, agentId: string, sessionId: string): Meta {
  return parentToolCallId
    ? childSubagentMeta(parentToolCallId, agentId, sessionId)
    : { subagent: { agentId, sessionId } }
}

// v2 replaces the entire card content, including its session reference.
function withChildSession(update: AgentEvent, child?: Descriptor | null): AgentEvent {
  if (!child || update.type !== 'tool_call_update' || !('content' in update)) return update
  // A launch can return before Pi assigns the final session ID.
  if (!child.sessionFile && !child.converged) child.parentContent = update.content
  return { ...update, sessionId: child.sessionId, _meta: parentSubagentMeta(child.agentId, child.sessionId) }
}

function translateChildHistory(
  child: ChildArtifact,
  parentToolCallId: string | undefined,
  raw: string,
  ids: MessageIds,
  skipUser = true,
  onFirstUser?: (text: string) => AgentEvent[],
  onChildToolResult?: (message: Record<string, unknown>) => { child: Descriptor; updates: AgentEvent[] } | undefined
): AgentEvent[] {
  const meta = scopeMeta(parentToolCallId, child.agentId, child.sessionId)
  const updates: AgentEvent[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    let entry: unknown
    try { entry = JSON.parse(line) } catch { continue }
    const message = entryMessage(entry)
    if (!message) continue
    if (skipUser && message.role === 'user') {
      skipUser = false
      const firstText = normalizePiMessageText(message.content)
      if (firstText && onFirstUser) updates.push(...onFirstUser(firstText))
      continue
    }
    skipUser = false
    const nested = message.role === 'toolResult' ? onChildToolResult?.(message) : undefined
    const declaration = nested?.updates.shift()
    if (declaration) updates.push(declaration) // Declare before the tool card references it.
    let previousId: string | undefined
    for (const update of piMessageToUpdates(message, {
      nextMessageId: () => ids.next(message),
      richToolContent: result => toolResultToContent(result),
      cwd: child.cwd
    })) {
      // Chunks append on v2. Clear earlier content once before replaying a retained message.
      if ((update.type === 'agent_message_chunk' || update.type === 'user_message_chunk' || update.type === 'agent_thought_chunk') &&
          update.messageId && update.messageId !== previousId) {
        previousId = update.messageId
        const type = update.type === 'agent_message_chunk' ? 'agent_message' : update.type === 'user_message_chunk' ? 'user_message' : 'agent_thought'
        updates.push({ type, messageId: update.messageId, content: [], targetSessionId: child.sessionId, _meta: meta })
      }
      updates.push({ ...withChildSession(update, nested?.child), targetSessionId: child.sessionId, _meta: meta })
    }
    if (nested) updates.push(...nested.updates)
  }
  if (isTerminalSubagentState(child.state)) {
    const cancelled = child.state === 'stopped' && (child.stoppedByUser || child.cancelledByParent)
    const stopReason: TurnStopReason = cancelled ? 'cancelled' : child.state === 'completed' ? 'end_turn' : 'error'
    const error = stopReason === 'error' && child.error ? { code: -32603, message: child.error } : undefined
    updates.push({
      type: 'turn_state',
      state: 'idle',
      stopReason,
      ...(error ? { error } : {}),
      targetSessionId: child.sessionId,
      _meta: meta
    })
  }
  return updates
}

function listMetaAgentIds(scope: SubagentScope): string[] {
  if (!existsSync(scope.directory) || !noLinksWithin(scope.root, scope.directory)) return []
  try {
    const ids: string[] = []
    for (const name of readdirSync(scope.directory)) {
      const match = /^agent-([a-f0-9]{8})\.meta\.json$/.exec(name)
      if (!match) continue
      const file = join(scope.directory, name)
      if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) continue
      ids.push(match[1]!)
    }
    return ids
  } catch {
    return []
  }
}

/** Tails child JSONL + metadata under the parent's subagent & workflow directories and emits v2-native + v1-compatible updates. */
export class SubagentBridge {
  private readonly rootSessionId: string
  private readonly parentSessionFile: string | null
  private readonly parentCwd: string
  private readonly emit: (update: AgentEvent) => void
  private readonly isReplaying: () => boolean
  private readonly onBackgroundFinished: () => void
  private readonly onCancelSubagent?: (target: SubagentCancelTarget) => Promise<void> | void
  private readonly children = new Map<string, Descriptor>()
  private readonly workflows = new Map<string, WorkflowTracker>()
  private disposed = false

  constructor(options: BridgeOptions) {
    this.parentSessionFile = options.parentSessionFile
    this.parentCwd = options.parentCwd ?? ''
    const headerId = options.parentSessionFile ? readPiSessionFileHeader(options.parentSessionFile)?.sessionId : undefined
    this.rootSessionId = options.parentSessionId ?? headerId ?? 'root'
    this.emit = options.emit
    this.isReplaying = options.isReplaying ?? (() => false)
    this.onBackgroundFinished = options.onBackgroundFinished ?? (() => {})
    this.onCancelSubagent = options.onCancelSubagent
  }

  linkToolUpdate(update: AgentEvent): AgentEvent {
    return update.type === 'tool_call_update' ? withChildSession(update, this.children.get(update.toolCallId)) : update
  }

  /** Emits the initial subagent declaration before any tool_call_update references this child. */
  declareToolResult(parentToolCallId: string, value: unknown, promptText?: string): Meta | undefined {
    if (this.disposed) return undefined
    const descriptor = this.upsertRootChild(parentToolCallId, value, promptText)
    if (!descriptor) return undefined
    this.ensureDeclared(descriptor, update => this.emit(update))
    return parentSubagentMeta(descriptor.agentId, descriptor.sessionId)
  }

  /** Starts watching the child behind an Agent tool result and returns the parent-scope metadata. */
  onToolResult(parentToolCallId: string, value: unknown, replay = false, promptText?: string): Meta | undefined {
    if (this.disposed) return undefined
    const descriptor = this.upsertRootChild(parentToolCallId, value, promptText)
    if (!descriptor) return undefined
    if (!replay) {
      this.ensureDeclared(descriptor, update => this.emit(update))
      this.emitDispatchMessageIfReady(descriptor, update => this.emit(update))
    }
    this.attachWatchers(descriptor)
    if (!replay) this.poll(descriptor)
    return parentSubagentMeta(descriptor.agentId, descriptor.sessionId)
  }

  /** Watches workflow-spawned agent records under `<sessionDir>/workflows/<parentPiId>/<runId>/agents/`. */
  onWorkflowResult(parentToolCallId: string, value: unknown, replay = false): void {
    if (this.disposed) return
    const details = workflowDetailsFromResult(value)
    if (!details) return
    const resolved = workflowScope(this.parentSessionFile, details.runId)
    if (!resolved) return
    const existing = this.workflows.get(details.runId)
    const tracker: WorkflowTracker = existing ?? {
      runId: details.runId,
      parentToolCallId,
      scope: resolved.scope,
      runFile: resolved.runFile,
      agentsDir: resolved.agentsDir,
      finished: false,
      children: new Map()
    }
    this.workflows.set(details.runId, tracker)
    if (!replay) {
      this.pollWorkflow(tracker)
      if (!tracker.finished && !tracker.timer) {
        tracker.timer = setInterval(() => this.pollWorkflow(tracker), POLL_MS)
        tracker.timer.unref?.()
      }
    }
  }

  /** Replays workflow-spawned subagents during session/load or session/resume(replayFrom: start). */
  replayWorkflow(parentToolCallId: string, value: unknown, includeHistory = true): AgentEvent[] {
    this.onWorkflowResult(parentToolCallId, value, true)
    const details = workflowDetailsFromResult(value)
    if (!details) return []
    const tracker = this.workflows.get(details.runId)
    if (!tracker) return []
    const updates: AgentEvent[] = []
    for (const agentId of listMetaAgentIds(tracker.scope)) {
      const descriptor = this.upsertChildInScope({
        map: tracker.children,
        key: agentId,
        scope: tracker.scope,
        agentId,
        parentSessionId: this.rootSessionId,
        parentToolCallId,
        depth: 1,
        workflowRunId: tracker.runId
      })
      if (!descriptor) continue
      updates.push(...this.restoreDescriptor(descriptor, includeHistory))
    }
    const wfState = readWorkflowState(tracker.runFile, tracker.scope)
    if (wfState && TERMINAL_WORKFLOW_STATES.has(wfState) && [...tracker.children.values()].every(child => child.converged)) {
      tracker.finished = true
      if (tracker.timer) clearInterval(tracker.timer)
      tracker.timer = undefined
    } else if (!tracker.timer) {
      tracker.timer = setInterval(() => this.pollWorkflow(tracker), POLL_MS)
      tracker.timer.unref?.()
    }
    return updates
  }

  /** Handles a SendMessage tool completion: mirrors outgoing/incoming session_message and re-watches resumed children. */
  onSendMessage(toolCallId: string, args: unknown, result: unknown): void {
    if (this.disposed) return
    const argRecord = isRecord(args) ? args : undefined
    const resRecord = isRecord(result) ? result : undefined
    const details = resRecord && isRecord(resRecord.details) ? resRecord.details : undefined
    const agentId = text(details?.agentId)
    const targetName = text(argRecord?.to)
    const descriptor = (agentId ? this.findByAgentId(agentId) : null) ?? (targetName ? this.findByName(targetName) : null)
    if (!descriptor) return

    const resumed = details?.resumed === true
    if (resumed) {
      descriptor.converged = false
      descriptor.terminal = false
      descriptor.resultStatus = null
      descriptor.metaState = 'running'
      descriptor.cancelled = false
      descriptor.runId = undefined
      descriptor.foreground = false
      descriptor.lastText = ''
      descriptor.error = undefined
      descriptor.finalStopReason = undefined
      descriptor.finalError = undefined
      descriptor.runSeq += 1
      descriptor.lastDeclaredSignature = undefined
      this.ensureDeclared(descriptor, update => this.emit(update))
      this.attachWatchers(descriptor)
    }

    const rawMessage = argRecord?.message
    const messageText = typeof rawMessage === 'string'
      ? rawMessage.trim()
      : isRecord(rawMessage)
        ? text(argRecord?.summary) ?? JSON.stringify(rawMessage)
        : undefined
    if (messageText) {
      for (const update of this.sessionMessagePair(
        descriptor.parentSessionId,
        descriptor.sessionId,
        messageText,
        `pi-acp:sm:send:${toolCallId}`,
        descriptor
      )) this.emit(update)
    }
    if (resumed) this.poll(descriptor)
  }

  /** Mirrors a parent-wake agent-result custom message if converge() has not already emitted the return session_message. */
  onAgentResultMessage(agentId: string, contentText: string): void {
    if (this.disposed || !contentText.trim()) return
    const descriptor = this.findByAgentId(agentId)
    if (!descriptor || descriptor.resultMessageSentRun >= descriptor.runSeq) return
    descriptor.resultMessageSentRun = descriptor.runSeq
    for (const update of this.sessionMessagePair(
      descriptor.sessionId,
      descriptor.parentSessionId,
      contentText.trim(),
      `pi-acp:sm:result:${descriptor.agentId}:${descriptor.runId ?? descriptor.runSeq}`,
      descriptor
    )) this.emit(update)
  }

  replay(parentToolCallId: string, value: unknown, includeHistory = true): AgentEvent[] {
    const descriptor = this.upsertRootChild(parentToolCallId, value)
    if (!descriptor) return []
    // A foreground launch may have finished before a later SendMessage resumed it in the background.
    if (descriptor.resultStatus && descriptor.metaState && !isTerminalSubagentState(descriptor.metaState)) {
      descriptor.terminal = false
      descriptor.resultStatus = null
      descriptor.foreground = false
    }
    return this.restoreDescriptor(descriptor, includeHistory)
  }

  getSubagentInfo(sessionId: string): SubagentInfo | null {
    const descriptor = this.findBySessionId(sessionId)
    if (!descriptor) return null
    const live = !descriptor.converged && !descriptor.terminal && !isTerminalSubagentState(descriptor.metaState)
    return {
      agentId: descriptor.agentId,
      sessionId: descriptor.sessionId,
      parentSessionId: descriptor.parentSessionId,
      cwd: descriptor.cwd || this.parentCwd,
      sessionFile: descriptor.sessionFile,
      ...(descriptor.model ? { model: descriptor.model } : {}),
      ...(descriptor.thinkingLevel ? { thinkingLevel: descriptor.thinkingLevel } : {}),
      live,
      canCancel: this.canCancel(descriptor),
      state: this.stateSnapshot(descriptor)
    }
  }

  async cancelSubagent(sessionId: string): Promise<boolean> {
    if (this.disposed) return false
    const descriptor = this.findBySessionId(sessionId)
    if (!descriptor || !this.canCancel(descriptor)) return false
    const target: SubagentCancelTarget = {
      agentId: descriptor.agentId,
      sessionId: descriptor.sessionId,
      metaFile: descriptor.metaFile
    }
    if (this.onCancelSubagent) {
      await this.onCancelSubagent(target)
      return true
    }
    const cancelFile = join(dirname(descriptor.metaFile), `agent-${descriptor.agentId}.cancel`)
    if (!noLinksWithin(descriptor.scope.root, cancelFile) || !existsSync(dirname(cancelFile))) return false
    try {
      writeJsonAtomic(cancelFile, {
        agentId: descriptor.agentId, sessionId: descriptor.sessionId, runId: descriptor.runId, requestedAt: Date.now()
      })
      return true
    } catch {
      return false
    }
  }

  private backgroundChildren(): Descriptor[] {
    return this.allRootDescriptors().filter(child => !child.foreground && !child.converged)
  }

  backgroundWork(): BackgroundWorkItem[] {
    return this.backgroundChildren().map(child => ({ type: 'subagent', sessionId: child.sessionId }))
  }

  backgroundDeclarations(): AgentEvent[] {
    return this.backgroundChildren().map(child => this.buildSubagentUpdate(child))
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const descriptor of this.children.values()) this.disposeDescriptor(descriptor)
    this.children.clear()
    for (const tracker of this.workflows.values()) {
      if (tracker.timer) clearInterval(tracker.timer)
      tracker.timer = undefined
      for (const child of tracker.children.values()) this.disposeDescriptor(child)
      tracker.children.clear()
    }
    this.workflows.clear()
  }

  private disposeDescriptor(descriptor: Descriptor): void {
    this.stopWatchers(descriptor)
    for (const child of descriptor.children.values()) this.disposeDescriptor(child)
    descriptor.children.clear()
  }

  private upsertRootChild(parentToolCallId: string, value: unknown, promptText?: string): Descriptor | null {
    const details = subagentDetailsFromResult(value)
    if (!details) return null
    const scope = subagentScope(this.parentSessionFile)
    if (!scope) return null
    return this.upsertChildInScope({
      map: this.children,
      key: parentToolCallId,
      scope,
      agentId: details.agentId,
      parentSessionId: this.rootSessionId,
      parentToolCallId,
      depth: 1,
      details,
      promptText
    })
  }

  private upsertChildInScope(params: {
    map: Map<string, Descriptor>
    key: string
    scope: SubagentScope
    agentId: string
    parentSessionId: string
    parentToolCallId?: string
    depth: number
    details?: ReturnType<typeof subagentDetailsFromResult>
    promptText?: string
    workflowRunId?: string
  }): Descriptor | null {
    const artifact = resolveArtifactInScope(params.scope, params.agentId, {
      sessionFile: params.details?.sessionFile
    })
    if (!artifact) return null
    // Directory scans can see a starting record before Pi has allocated its session ID.
    if (!params.details && !artifact.sessionFile && !isTerminalSubagentState(artifact.state)) return null
    const existing = params.map.get(params.key)
    const foreground = params.workflowRunId
      ? false
      : params.details
        ? params.details.status !== 'async_launched'
        : artifact.foreground ?? true
    const descriptor: Descriptor = existing ?? {
      agentId: artifact.agentId,
      sessionId: artifact.sessionId,
      parentSessionId: params.parentSessionId,
      parentToolCallId: params.parentToolCallId,
      depth: params.depth,
      scope: params.scope,
      sessionFile: artifact.sessionFile,
      metaFile: artifact.metaFile,
      cwd: artifact.cwd,
      name: artifact.name ?? params.details?.name,
      definitionName: artifact.definitionName ?? params.details?.agentType,
      description: artifact.description ?? params.details?.description,
      model: artifact.model,
      thinkingLevel: artifact.thinkingLevel,
      kind: artifact.kind ?? (params.workflowRunId ? 'workflow-agent' : undefined),
      backend: artifact.backend,
      worktree: artifact.worktree,
      workflowRunId: params.workflowRunId,
      terminal: false,
      converged: false,
      resultStatus: null,
      metaState: artifact.state,
      foreground,
      startAtEnd: params.details?.resumed === true,
      cancelled: false,
      dispatchedPrompt: text(params.promptText) ?? params.details?.prompt,
      dispatchedPromptSent: false,
      runSeq: 1,
      resultMessageSentRun: 0,
      reportedChildBackground: false,
      offset: 0,
      partial: Buffer.alloc(0),
      ids: new MessageIds(`pi-acp:sub:${artifact.agentId}`),
      skipFirstUser: true,
      lastText: '',
      children: new Map()
    }
    descriptor.agentId = artifact.agentId
    if (params.parentToolCallId && !descriptor.parentToolCallId) descriptor.parentToolCallId = params.parentToolCallId
    if (artifact.sessionFile) {
      descriptor.sessionFile = artifact.sessionFile
      descriptor.cwd = artifact.cwd || descriptor.cwd
      descriptor.sessionId = artifact.sessionId
    } else if (artifact.cwd && !descriptor.cwd) {
      descriptor.cwd = artifact.cwd
    }
    if (artifact.name) descriptor.name = artifact.name
    else if (params.details?.name && !descriptor.name) descriptor.name = params.details.name
    if (artifact.definitionName) descriptor.definitionName = artifact.definitionName
    else if (params.details?.agentType && !descriptor.definitionName) descriptor.definitionName = params.details.agentType
    if (artifact.description) descriptor.description = artifact.description
    else if (params.details?.description && !descriptor.description) descriptor.description = params.details.description
    if (artifact.model) descriptor.model = artifact.model
    if (artifact.thinkingLevel) descriptor.thinkingLevel = artifact.thinkingLevel
    if (artifact.kind) descriptor.kind = artifact.kind
    if (artifact.backend) descriptor.backend = artifact.backend
    if (artifact.worktree) descriptor.worktree = artifact.worktree
    if (artifact.runId) descriptor.runId = artifact.runId
    if (artifact.stoppedByUser || artifact.cancelledByParent) descriptor.cancelled = true
    if (artifact.error) descriptor.error = artifact.error
    else if (params.details?.error && !descriptor.error) descriptor.error = params.details.error
    if (artifact.state) descriptor.metaState = artifact.state
    if (!descriptor.dispatchedPrompt) descriptor.dispatchedPrompt = text(params.promptText) ?? params.details?.prompt

    const status = params.details?.status
    if (status === 'async_launched') descriptor.foreground = false
    if (status === 'completed' || status === 'failed' || status === 'stopped') {
      descriptor.resultStatus = status
      descriptor.terminal = true
      if (!descriptor.workflowRunId) descriptor.foreground = true
    }
    if (isTerminalSubagentState(descriptor.metaState)) descriptor.terminal = true
    params.map.set(params.key, descriptor)
    return descriptor
  }

  private restoreDescriptor(descriptor: Descriptor, includeHistory: boolean): AgentEvent[] {
    if (!includeHistory) {
      // Snapshot EOF now, not at SendMessage completion: the new turn can already have written output then.
      if (descriptor.sessionFile) {
        try { descriptor.offset = statSync(descriptor.sessionFile).size } catch { /* not created yet */ }
      }
      descriptor.skipFirstUser = false
      descriptor.dispatchedPromptSent = true
      if (descriptor.terminal) this.converge(descriptor)
      else this.attachWatchers(descriptor)
      return []
    }

    // A full replay must not inherit the live stream's emission guards.
    descriptor.announcedSessionId = undefined
    descriptor.dispatchedPromptSent = false
    descriptor.lastText = ''
    descriptor.converged = false
    let raw = Buffer.alloc(0)
    if (descriptor.sessionFile) {
      try { raw = readFileSync(descriptor.sessionFile) } catch { /* lazily created */ }
    }
    const end = raw.lastIndexOf(0x0a) + 1
    descriptor.offset = end
    descriptor.partial = Buffer.alloc(0)
    descriptor.startAtEnd = false
    descriptor.skipFirstUser = end === 0
    descriptor.ids = new MessageIds(`pi-acp:sub:${descriptor.agentId}`)

    const updates: AgentEvent[] = []
    this.ensureDeclared(descriptor, update => updates.push(update))
    this.emitDispatchMessageIfReady(descriptor, update => updates.push(update))

    const replayedChildren = new Set<string>()
    const history = translateChildHistory(
      { ...descriptor, state: null },
      descriptor.parentToolCallId,
      raw.subarray(0, end).toString('utf8'),
      descriptor.ids,
      true,
      firstText => {
        if (descriptor.dispatchedPromptSent) return []
        descriptor.dispatchedPrompt = firstText
        const emitted: AgentEvent[] = []
        this.emitDispatchMessageIfReady(descriptor, update => emitted.push(update))
        return emitted
      },
      message => {
        const child = this.nestedToolResult(descriptor, message, replayedChildren)
        if (!child) return undefined
        replayedChildren.add(child.agentId)
        return { child, updates: this.restoreDescriptor(child, true) }
      }
    )
    updates.push(...history)
    for (const update of history) {
      if (update.type === 'agent_message_chunk' && update.targetSessionId === descriptor.sessionId && update.content.type === 'text') {
        // Pi persists complete assistant messages, including earlier runs of the same agent.
        descriptor.lastText = update.content.text
      }
    }
    // Also discover any nested grandchildren on disk that were not yet linked by a toolResult.
    if (descriptor.sessionFile && descriptor.depth < MAX_SUBAGENT_DEPTH) {
      const nestedScope = subagentScope(descriptor.sessionFile)
      if (nestedScope) {
        for (const agentId of listMetaAgentIds(nestedScope)) {
          if (replayedChildren.has(agentId)) continue
          const nested = this.upsertChildInScope({
            map: descriptor.children,
            key: agentId,
            scope: nestedScope,
            agentId,
            parentSessionId: descriptor.sessionId,
            depth: descriptor.depth + 1
          })
          if (nested) updates.push(...this.restoreDescriptor(nested, true))
        }
      }
    }
    if (descriptor.terminal) {
      descriptor.resultMessageSentRun = 0
      updates.push(...this.converge(descriptor))
    } else {
      this.attachWatchers(descriptor)
    }
    return updates
  }

  private nestedToolResult(parent: Descriptor, message: Record<string, unknown>, replayed?: Set<string>): Descriptor | null {
    if (message.toolName !== 'Agent' || !parent.sessionFile || parent.depth >= MAX_SUBAGENT_DEPTH) return null
    const details = subagentDetailsFromResult(message)
    if (!details || replayed?.has(details.agentId)) return null
    const nestedScope = subagentScope(parent.sessionFile)
    if (!nestedScope) return null
    return this.upsertChildInScope({
      map: parent.children,
      key: details.agentId,
      scope: nestedScope,
      agentId: details.agentId,
      parentSessionId: parent.sessionId,
      parentToolCallId: text(message.toolCallId),
      depth: parent.depth + 1,
      details
    })
  }

  private canCancel(descriptor: Descriptor): boolean {
    return !descriptor.terminal && !descriptor.converged && !isTerminalSubagentState(descriptor.metaState) && descriptor.backend !== 'herdr'
  }

  private childBackgroundWork(descriptor: Descriptor): BackgroundWorkItem[] {
    const items: BackgroundWorkItem[] = []
    for (const child of descriptor.children.values()) {
      if (!child.foreground && !child.converged) items.push({ type: 'subagent', sessionId: child.sessionId })
    }
    if (items.length > 0) descriptor.reportedChildBackground = true
    return items
  }

  private stateSnapshot(descriptor: Descriptor): SubagentStateSnapshot {
    const background = this.childBackgroundWork(descriptor)
    const bgField = descriptor.reportedChildBackground ? { background } : {}
    if (!descriptor.converged && !descriptor.terminal && !isTerminalSubagentState(descriptor.metaState)) {
      return { state: 'running', ...bgField }
    }
    return {
      state: 'idle',
      ...(descriptor.finalStopReason ? { stopReason: descriptor.finalStopReason } : {}),
      ...(descriptor.finalError ? { error: descriptor.finalError } : {}),
      ...bgField
    }
  }

  private subagentTitle(descriptor: Descriptor): string {
    return descriptor.name || descriptor.definitionName || descriptor.agentId
  }

  private subagentMeta(descriptor: Descriptor): Meta {
    const meta: Record<string, unknown> = { agentId: descriptor.agentId }
    if (descriptor.kind) meta.kind = descriptor.kind
    if (descriptor.definitionName) meta.definitionName = descriptor.definitionName
    if (descriptor.workflowRunId) meta.workflowRunId = descriptor.workflowRunId
    if (descriptor.worktree) meta.worktree = descriptor.worktree
    return meta
  }

  private buildSubagentUpdate(descriptor: Descriptor, opts: {
    state?: 'running' | 'idle'
    stopReason?: TurnStopReason
    error?: EventError
  } = {}): AgentEvent {
    const background = this.childBackgroundWork(descriptor)
    const state = opts.state ?? (descriptor.terminal || isTerminalSubagentState(descriptor.metaState) ? 'idle' : 'running')
    const cwd = descriptor.cwd && isAbsolute(descriptor.cwd) ? descriptor.cwd : undefined
    const capabilities = this.canCancel(descriptor) ? { cancel: {} } : {}
    return {
      type: 'subagent',
      sessionId: descriptor.sessionId,
      title: this.subagentTitle(descriptor),
      ...(descriptor.description ? { description: descriptor.description } : {}),
      ...(cwd ? { cwd } : {}),
      capabilities,
      state,
      ...(opts.stopReason ? { stopReason: opts.stopReason } : {}),
      ...(opts.stopReason === 'error' && opts.error ? { error: opts.error } : {}),
      ...(descriptor.reportedChildBackground ? { background } : {}),
      _meta: this.subagentMeta(descriptor),
      ...(descriptor.parentSessionId !== this.rootSessionId ? { targetSessionId: descriptor.parentSessionId } : {})
    }
  }

  private ensureDeclared(descriptor: Descriptor, emitFn: (update: AgentEvent) => void): void {
    const cwd = descriptor.cwd && isAbsolute(descriptor.cwd) ? descriptor.cwd : ''
    const signature = JSON.stringify([
      descriptor.sessionId,
      this.subagentTitle(descriptor),
      descriptor.description ?? '',
      cwd,
      this.canCancel(descriptor),
      descriptor.worktree?.path ?? ''
    ])
    if (descriptor.announcedSessionId === descriptor.sessionId && descriptor.lastDeclaredSignature === signature) return
    const sessionIdChanged = descriptor.announcedSessionId !== undefined && descriptor.announcedSessionId !== descriptor.sessionId
    descriptor.announcedSessionId = descriptor.sessionId
    descriptor.lastDeclaredSignature = signature
    emitFn(this.buildSubagentUpdate(descriptor))
    if (sessionIdChanged && descriptor.parentToolCallId && !descriptor.workflowRunId) {
      emitFn({
        type: 'tool_call_update',
        toolCallId: descriptor.parentToolCallId,
        sessionId: descriptor.sessionId,
        content: descriptor.parentContent,
        _meta: parentSubagentMeta(descriptor.agentId, descriptor.sessionId),
        ...(descriptor.parentSessionId !== this.rootSessionId ? { targetSessionId: descriptor.parentSessionId } : {})
      })
      descriptor.parentContent = undefined
    }
  }

  private emitDispatchMessageIfReady(descriptor: Descriptor, emitFn: (update: AgentEvent) => void): void {
    if (descriptor.dispatchedPromptSent || !descriptor.dispatchedPrompt) return
    descriptor.dispatchedPromptSent = true
    const dispatchId = descriptor.workflowRunId
      ? `${descriptor.parentToolCallId}:${descriptor.agentId}`
      : descriptor.parentToolCallId ?? descriptor.agentId
    const baseId = `pi-acp:sm:dispatch:${dispatchId}`
    for (const update of this.sessionMessagePair(
      descriptor.parentSessionId,
      descriptor.sessionId,
      descriptor.dispatchedPrompt,
      baseId,
      descriptor
    )) emitFn(update)
  }

  private sessionMessagePair(
    senderSessionId: string,
    recipientSessionId: string,
    contentText: string,
    baseId: string,
    descriptor: Descriptor
  ): AgentEvent[] {
    const outId = `${baseId}:out`
    const inId = `${baseId}:in`
    const childMeta = scopeMeta(descriptor.parentToolCallId, descriptor.agentId, descriptor.sessionId)
    const content = [{ type: 'text' as const, text: contentText }]
    const senderTarget = senderSessionId !== this.rootSessionId ? { targetSessionId: senderSessionId } : {}
    const recipientTarget = recipientSessionId !== this.rootSessionId ? { targetSessionId: recipientSessionId } : {}
    const senderMeta = senderSessionId === descriptor.sessionId ? { _meta: childMeta } : {}
    const recipientMeta = recipientSessionId === descriptor.sessionId ? { _meta: childMeta } : {}
    return [
      {
        type: 'session_message',
        messageId: outId,
        senderSessionId,
        recipientSessionId,
        recipientMessageId: inId,
        content,
        ...senderTarget,
        ...senderMeta
      },
      {
        type: 'session_message',
        messageId: inId,
        senderSessionId,
        recipientSessionId,
        senderMessageId: outId,
        content,
        ...recipientTarget,
        ...recipientMeta
      }
    ]
  }

  private attachWatchers(descriptor: Descriptor): void {
    if (descriptor.timer || descriptor.converged || this.disposed) return
    const watchSafely = (file: string, callback: () => void): ReturnType<typeof watch> | undefined => {
      if (!existsSync(file)) return undefined
      try { return watch(file, { persistent: false }, callback) } catch { return undefined }
    }
    const refresh = () => this.poll(descriptor)
    if (descriptor.sessionFile) descriptor.watcher = watchSafely(descriptor.sessionFile, refresh)
    descriptor.metaWatcher = watchSafely(descriptor.metaFile, refresh)
    descriptor.timer = setInterval(refresh, POLL_MS)
    descriptor.timer.unref?.()
  }

  private pollWorkflow(tracker: WorkflowTracker): void {
    if (this.disposed || tracker.finished || this.isReplaying()) return
    if (!noLinksWithin(tracker.scope.root, tracker.agentsDir)) {
      if (tracker.timer) clearInterval(tracker.timer)
      tracker.timer = undefined
      tracker.finished = true
      return
    }
    for (const agentId of listMetaAgentIds(tracker.scope)) {
      const existing = tracker.children.get(agentId)
      const descriptor = existing ?? this.upsertChildInScope({
        map: tracker.children,
        key: agentId,
        scope: tracker.scope,
        agentId,
        parentSessionId: this.rootSessionId,
        parentToolCallId: tracker.parentToolCallId,
        depth: 1,
        workflowRunId: tracker.runId
      })
      if (!descriptor) continue
      if (!existing) tracker.backgroundChanged = true
      this.ensureDeclared(descriptor, update => this.emit(update))
      this.attachWatchers(descriptor)
      this.poll(descriptor)
    }
    const wfState = readWorkflowState(tracker.runFile, tracker.scope)
    if (wfState && TERMINAL_WORKFLOW_STATES.has(wfState)) {
      // A failed launch removes its metadata instead of writing a terminal record.
      for (const child of tracker.children.values()) {
        if (child.converged || existsSync(child.metaFile)) continue
        child.terminal = true
        child.resultStatus = 'failed'
        this.poll(child)
      }
      if ([...tracker.children.values()].every(child => child.converged)) {
        tracker.finished = true
        if (tracker.timer) clearInterval(tracker.timer)
        tracker.timer = undefined
      }
    }
    // A watcher can finish one worker before this scan discovers its replacement.
    if (tracker.backgroundChanged) {
      tracker.backgroundChanged = false
      this.onBackgroundFinished()
    }
  }

  private poll(descriptor: Descriptor): void {
    if (this.disposed || descriptor.converged || this.isReplaying()) return
    const scope = descriptor.scope
    if (!noLinksWithin(scope.root, descriptor.metaFile) ||
        (descriptor.sessionFile && !noLinksWithin(scope.root, descriptor.sessionFile))) {
      this.stopWatchers(descriptor)
      descriptor.converged = true
      return
    }
    const meta = readMeta(descriptor.metaFile, descriptor.agentId, scope)
    if (meta) {
      if (meta.state) descriptor.metaState = meta.state
      if (meta.error) descriptor.error = meta.error
      if (meta.name) descriptor.name = meta.name
      if (meta.definitionName) descriptor.definitionName = meta.definitionName
      if (meta.description) descriptor.description = meta.description
      if (meta.cwd && !descriptor.cwd) descriptor.cwd = meta.cwd
      if (meta.model) descriptor.model = meta.model
      if (meta.thinkingLevel) descriptor.thinkingLevel = meta.thinkingLevel
      if (meta.kind) descriptor.kind = meta.kind
      if (meta.backend) descriptor.backend = meta.backend
      if (meta.worktree) descriptor.worktree = meta.worktree
      descriptor.runId ??= meta.runId
      if (meta.stoppedByUser || meta.cancelledByParent) descriptor.cancelled = true
      if (meta.sessionFile && !descriptor.sessionFile) {
        const child = validatedChildFile(scope, meta.sessionFile)
        if (child) {
          descriptor.sessionFile = child.file
          descriptor.sessionId = child.sessionId
          const cwd = readPiSessionFileHeader(child.file)?.cwd
          if (cwd) descriptor.cwd = cwd
          if (!descriptor.watcher && existsSync(child.file)) {
            try { descriptor.watcher = watch(child.file, { persistent: false }, () => this.poll(descriptor)) } catch { /* polling covers it */ }
          }
        }
      }
      if (isTerminalSubagentState(meta.state)) descriptor.terminal = true
    }
    // Emit initial declaration or patch changed title/description/cwd/sessionId before any child events.
    this.ensureDeclared(descriptor, update => this.emit(update))
    this.emitDispatchMessageIfReady(descriptor, update => this.emit(update))

    // Session files are created lazily by Pi; attach the watcher once the file appears.
    if (descriptor.sessionFile && existsSync(descriptor.sessionFile)) {
      const header = readPiSessionFileHeader(descriptor.sessionFile)
      if (!header || header.sessionId !== descriptor.sessionId) return
      if (!descriptor.watcher) {
        try { descriptor.watcher = watch(descriptor.sessionFile, { persistent: false }, () => this.poll(descriptor)) } catch { /* polling covers it */ }
      }
      if (header.cwd !== descriptor.cwd) {
        descriptor.cwd = header.cwd
        this.ensureDeclared(descriptor, update => this.emit(update))
      }
      if (descriptor.startAtEnd) {
        try { descriptor.offset = statSync(descriptor.sessionFile).size } catch { return }
        descriptor.startAtEnd = false
        descriptor.skipFirstUser = false
      }
      this.drain(descriptor)
      this.discoverNestedChildren(descriptor)
    }
    if (descriptor.terminal && !this.isReplaying()) {
      for (const child of descriptor.children.values()) this.poll(child)
      for (const update of this.converge(descriptor)) this.emit(update)
      if (!descriptor.foreground && descriptor.parentSessionId === this.rootSessionId) {
        const tracker = descriptor.workflowRunId && this.workflows.get(descriptor.workflowRunId)
        if (tracker && !tracker.finished) tracker.backgroundChanged = true
        else this.onBackgroundFinished()
      }
    }
  }

  private discoverNestedChildren(parent: Descriptor): void {
    if (!parent.sessionFile || parent.depth >= MAX_SUBAGENT_DEPTH) return
    const nestedScope = subagentScope(parent.sessionFile)
    if (!nestedScope) return
    for (const agentId of listMetaAgentIds(nestedScope)) {
      const existing = parent.children.get(agentId)
      const nested = existing ?? this.upsertChildInScope({
        map: parent.children,
        key: agentId,
        scope: nestedScope,
        agentId,
        parentSessionId: parent.sessionId,
        depth: parent.depth + 1
      })
      if (!nested) continue
      this.ensureDeclared(nested, update => this.emit(update))
      this.attachWatchers(nested)
      this.poll(nested)
    }
  }

  private drain(descriptor: Descriptor): void {
    if (!descriptor.sessionFile) return
    for (;;) {
      let size = 0
      try { size = statSync(descriptor.sessionFile).size } catch { return }
      const consumed = descriptor.offset
      if (size < consumed + descriptor.partial.length) {
        descriptor.offset = 0
        descriptor.partial = Buffer.alloc(0)
        descriptor.ids = new MessageIds(`pi-acp:sub:${descriptor.agentId}`)
        descriptor.skipFirstUser = true
        continue
      }
      const readFrom = consumed + descriptor.partial.length
      if (size <= readFrom) return
      let chunk: Buffer
      try {
        const fd = openSync(descriptor.sessionFile, 'r')
        try {
          const buf = Buffer.alloc(Math.min(size - readFrom, 256 * 1024))
          const n = readSync(fd, buf, 0, buf.length, readFrom)
          chunk = buf.subarray(0, n)
        } finally { closeSync(fd) }
      } catch { return }
      if (!chunk.length) return
      const combined = Buffer.concat([descriptor.partial, chunk])
      const lastNewline = combined.lastIndexOf(0x0a)
      if (lastNewline < 0) {
        descriptor.partial = combined
        if (readFrom + chunk.length < size) continue
        return
      }
      const body = combined.subarray(0, lastNewline + 1).toString('utf8')
      const tail = combined.subarray(lastNewline + 1)
      descriptor.offset = consumed + combined.length - tail.length
      descriptor.partial = Buffer.from(tail)
      this.consume(descriptor, body)
      if (descriptor.partial.length === 0 && size <= descriptor.offset) return
    }
  }

  private consume(descriptor: Descriptor, body: string): void {
    const meta = scopeMeta(descriptor.parentToolCallId, descriptor.agentId, descriptor.sessionId)
    for (const line of body.split(/\r?\n/)) {
      if (!line.trim()) continue
      let entry: unknown
      try { entry = JSON.parse(line) } catch { continue }
      const message = entryMessage(entry)
      if (!message) continue
      if (descriptor.skipFirstUser && message.role === 'user') {
        descriptor.skipFirstUser = false
        const firstText = normalizePiMessageText(message.content)
        if (firstText && !descriptor.dispatchedPromptSent) {
          descriptor.dispatchedPrompt = firstText
          this.emitDispatchMessageIfReady(descriptor, update => this.emit(update))
        }
        continue
      }
      descriptor.skipFirstUser = false
      const nested = message.role === 'toolResult' ? this.nestedToolResult(descriptor, message) : null
      if (nested) this.ensureDeclared(nested, update => this.emit(update))
      const updates = piMessageToUpdates(message, {
        nextMessageId: () => descriptor.ids.next(message),
        richToolContent: result => toolResultToContent(result),
        cwd: descriptor.cwd
      })
      for (const update of updates) {
        if (update.type === 'agent_message_chunk') {
          const part = update.content
          if (part.type === 'text') descriptor.lastText = part.text
        }
        this.emit({ ...withChildSession(update, nested), targetSessionId: descriptor.sessionId, _meta: meta })
      }
      if (nested) {
        this.emitDispatchMessageIfReady(nested, update => this.emit(update))
        this.attachWatchers(nested)
        this.poll(nested)
      }
    }
  }

  private converge(descriptor: Descriptor): AgentEvent[] {
    if (descriptor.converged || this.disposed) return []
    descriptor.converged = true
    descriptor.parentContent = undefined
    this.stopWatchers(descriptor)
    const meta = scopeMeta(descriptor.parentToolCallId, descriptor.agentId, descriptor.sessionId)
    const metaState = isTerminalSubagentState(descriptor.metaState) ? descriptor.metaState : null
    const state = metaState ?? descriptor.resultStatus ?? descriptor.metaState ?? 'completed'
    const completed = state === 'completed'
    const cancelled = state === 'stopped' && descriptor.cancelled
    const stopReason: TurnStopReason = cancelled ? 'cancelled' : completed ? 'end_turn' : 'error'
    const errorMessage = stopReason === 'error'
      ? (descriptor.error || (state === 'stopped' ? 'Subagent stopped' : 'Subagent failed'))
      : undefined
    const error: EventError | undefined = errorMessage ? { code: -32603, message: errorMessage } : undefined
    descriptor.finalStopReason = stopReason
    descriptor.finalError = error

    const updates: AgentEvent[] = []
    const output = completed
      ? descriptor.lastText.trim()
      : descriptor.error || descriptor.lastText.trim() || (cancelled ? 'Cancelled' : state === 'stopped' ? 'Stopped' : 'Failed')

    if (output && descriptor.resultMessageSentRun < descriptor.runSeq) {
      descriptor.resultMessageSentRun = descriptor.runSeq
      updates.push(...this.sessionMessagePair(
        descriptor.sessionId,
        descriptor.parentSessionId,
        output,
        `pi-acp:sm:result:${descriptor.agentId}:${descriptor.runId ?? descriptor.runSeq}`,
        descriptor
      ))
    }

    const childBg = this.childBackgroundWork(descriptor)
    updates.push(
      // Native v2 state snapshot on the child association (mirrors its final state & clears cancel capability).
      this.buildSubagentUpdate(descriptor, { state: 'idle', stopReason, error }),
      {
        type: 'turn_state',
        state: 'idle',
        stopReason,
        ...(error ? { error } : {}),
        ...(descriptor.reportedChildBackground ? { background: childBg } : {}),
        targetSessionId: descriptor.sessionId,
        _meta: meta
      }
    )

    // Foreground calls already finish through the normal parent tool_execution_end event;
    // workflow agents do not overwrite the enclosing Workflow tool call status.
    if (descriptor.foreground || descriptor.workflowRunId || !descriptor.parentToolCallId) return updates

    // Background runs finish after the parent tool call returned "running in the background".
    // A parent-scope update (without parentToolCallId meta) is what updates that parent step.
    const cardOutput = output || (completed ? 'Completed' : cancelled ? 'Cancelled' : state === 'stopped' ? 'Stopped' : 'Failed')
    updates.push({
      type: 'tool_call_update',
      toolCallId: descriptor.parentToolCallId,
      status: completed ? 'completed' : 'failed',
      sessionId: descriptor.sessionId,
      ...(cardOutput ? { content: [{ type: 'content' as const, content: { type: 'text' as const, text: cardOutput } }] } : {}),
      rawOutput: cardOutput,
      _meta: parentSubagentMeta(descriptor.agentId, descriptor.sessionId),
      ...(descriptor.parentSessionId !== this.rootSessionId ? { targetSessionId: descriptor.parentSessionId } : {})
    })
    return updates
  }

  private stopWatchers(descriptor: Descriptor): void {
    descriptor.watcher?.close()
    descriptor.watcher = undefined
    descriptor.metaWatcher?.close()
    descriptor.metaWatcher = undefined
    if (descriptor.timer) clearInterval(descriptor.timer)
    descriptor.timer = undefined
  }

  private allRootDescriptors(): Descriptor[] {
    const out: Descriptor[] = [...this.children.values()]
    for (const tracker of this.workflows.values()) out.push(...tracker.children.values())
    return out
  }

  private findDescriptor(predicate: (descriptor: Descriptor) => boolean): Descriptor | null {
    const queue = this.allRootDescriptors()
    while (queue.length) {
      const current = queue.shift()!
      if (predicate(current)) return current
      for (const child of current.children.values()) queue.push(child)
    }
    return null
  }

  private findBySessionId(sessionId: string): Descriptor | null {
    return this.findDescriptor(descriptor => descriptor.sessionId === sessionId)
  }

  private findByAgentId(agentId: string): Descriptor | null {
    return this.findDescriptor(descriptor => descriptor.agentId === agentId)
  }

  private findByName(name: string): Descriptor | null {
    return this.findDescriptor(descriptor => descriptor.name === name)
  }
}
