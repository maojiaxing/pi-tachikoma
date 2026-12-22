import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, statSync, watch } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { AgentEvent, Meta } from './events.ts'
import { piMessageToUpdates } from './translate/replay.ts'
import { toolResultToContent } from './translate/pi-tools.ts'
import {
  childSubagentMeta,
  parentSubagentMeta,
  subagentDetailsFromResult,
  subagentSessionIdFromFile
} from './translate/tool-events.ts'
import { MessageIds } from './translate/message-id.ts'

export type SubagentState = 'starting' | 'running' | 'idle' | 'interrupted' | 'completed' | 'failed' | 'stopped'

type Descriptor = {
  agentId: string
  sessionId: string
  parentToolCallId: string
  sessionFile: string | null
  metaFile: string
  cwd: string
  watched: boolean
  terminal: boolean
  converged: boolean
  resultStatus: SubagentState | null
  metaState: SubagentState | null
  foreground: boolean
  startAtEnd: boolean
  announcedSessionId?: string
  error?: string
  offset: number
  partial: Buffer
  ids: MessageIds
  skipFirstUser: boolean
  lastText: string
  watcher?: ReturnType<typeof watch>
  metaWatcher?: ReturnType<typeof watch>
  timer?: ReturnType<typeof setInterval>
}

type BridgeOptions = {
  parentSessionFile: string | null
  emit: (update: AgentEvent) => void
  isReplaying?: () => boolean
  onBackgroundFinished?: () => void
}

const POLL_MS = 100
const TERMINAL_STATES = new Set<SubagentState>(['completed', 'failed', 'stopped'])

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

type SubagentScope = { root: string; directory: string; parentPiId: string }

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
  sessionFile?: string
  error?: string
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
    return { state, ...(typeof parsed.sessionFile === 'string' ? { sessionFile: parsed.sessionFile } : {}), ...(text(parsed.error) ? { error: text(parsed.error) } : {}) }
  } catch {
    return null
  }
}

export type ChildArtifact = {
  agentId: string
  sessionId: string
  sessionFile: string | null
  metaFile: string
  cwd: string
  state: SubagentState | null
  error?: string
}

/** Resolves a child transcript from parent-recorded details or the child metadata, never outside the owned subtree. */
export function resolveChildArtifact(
  parentSessionFile: string | null,
  agentId: string,
  options: { sessionFile?: unknown } = {}
): ChildArtifact | null {
  const scope = subagentScope(parentSessionFile)
  if (!scope || !/^[a-f0-9]{8}$/.test(agentId)) return null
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
  return {
    agentId,
    sessionId: resolved?.sessionId ?? agentId,
    sessionFile,
    metaFile,
    cwd,
    state: meta?.state ?? null,
    ...(meta?.error ? { error: meta.error } : {})
  }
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

function translateChildHistory(child: ChildArtifact, parentToolCallId: string, raw: string, ids: MessageIds, skipUser = true): AgentEvent[] {
  const meta = childSubagentMeta(parentToolCallId, child.agentId, child.sessionId)
  const updates: AgentEvent[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    let entry: unknown
    try { entry = JSON.parse(line) } catch { continue }
    const message = entryMessage(entry)
    if (!message) continue
    if (skipUser && message.role === 'user') {
      skipUser = false
      continue
    }
    skipUser = false
    for (const update of piMessageToUpdates(message, {
      nextMessageId: () => ids.next(message),
      richToolContent: result => toolResultToContent(result),
      cwd: child.cwd
    })) updates.push({ ...update, _meta: meta })
  }
  if (isTerminalSubagentState(child.state)) {
    updates.push({
      type: 'turn_state',
      state: 'idle',
      stopReason: child.state === 'completed' ? 'end_turn' : 'error',
      _meta: meta
    })
  }
  return updates
}

/** Tails child JSONL + metadata under the parent's subagent directory and emits scoped + root terminal updates. */
export class SubagentBridge {
  private readonly parentSessionFile: string | null
  private readonly emit: (update: AgentEvent) => void
  private readonly isReplaying: () => boolean
  private readonly onBackgroundFinished: () => void
  private readonly children = new Map<string, Descriptor>()
  private disposed = false

  constructor(options: BridgeOptions) {
    this.parentSessionFile = options.parentSessionFile
    this.emit = options.emit
    this.isReplaying = options.isReplaying ?? (() => false)
    this.onBackgroundFinished = options.onBackgroundFinished ?? (() => {})
  }

  /** Starts watching the child behind an Agent tool result and returns the parent-scope metadata. */
  onToolResult(parentToolCallId: string, value: unknown, replay = false): Meta | undefined {
    if (this.disposed) return undefined
    const details = subagentDetailsFromResult(value)
    if (!details) return undefined
    const scope = subagentScope(this.parentSessionFile)
    if (!scope) return undefined
    const artifact = resolveChildArtifact(this.parentSessionFile, details.agentId, {
      sessionFile: details.sessionFile
    })
    if (!artifact) return undefined
    const existing = this.children.get(parentToolCallId)
    const descriptor: Descriptor = existing ?? {
      agentId: artifact.agentId,
      sessionId: artifact.sessionId,
      parentToolCallId,
      sessionFile: artifact.sessionFile,
      metaFile: artifact.metaFile,
      cwd: artifact.cwd,
      watched: false,
      terminal: false,
      converged: false,
      resultStatus: null,
      metaState: artifact.state,
      foreground: details.status !== 'async_launched',
      startAtEnd: details.resumed === true,
      offset: 0,
      partial: Buffer.alloc(0),
      ids: new MessageIds(`pi-acp:sub:${artifact.agentId}`),
      skipFirstUser: true,
      lastText: ''
    }
    descriptor.agentId = artifact.agentId
    if (artifact.sessionFile) {
      descriptor.sessionFile = artifact.sessionFile
      descriptor.cwd = artifact.cwd || descriptor.cwd
      descriptor.sessionId = artifact.sessionId
    }
    if (artifact.error) descriptor.error = artifact.error
    if (artifact.state) descriptor.metaState = artifact.state
    const status = details.status
    if (status === 'async_launched') descriptor.foreground = false
    if (status === 'completed' || status === 'failed' || status === 'stopped') {
      descriptor.resultStatus = status
      descriptor.terminal = true
      descriptor.foreground = true
    }
    this.children.set(parentToolCallId, descriptor)
    if (!replay) {
      // Native v2 declaration; the first upsert establishes ownership, later ones patch.
      this.emit({
        type: 'subagent',
        sessionId: descriptor.sessionId,
        title: descriptor.agentId,
        state: descriptor.terminal || isTerminalSubagentState(descriptor.metaState) ? 'idle' : 'running'
      })
      descriptor.announcedSessionId = descriptor.sessionId
    }
    if (!descriptor.watched) this.attachWatchers(descriptor, scope)
    if (!replay) this.poll(descriptor, scope)
    return parentSubagentMeta(descriptor.agentId, descriptor.sessionId)
  }

  replay(parentToolCallId: string, value: unknown): AgentEvent[] {
    this.onToolResult(parentToolCallId, value, true)
    const descriptor = this.children.get(parentToolCallId)
    if (!descriptor) return []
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
    const updates: AgentEvent[] = [{ type: 'subagent', sessionId: descriptor.sessionId, title: descriptor.agentId }, this.parentAssociation(descriptor), ...translateChildHistory({ ...descriptor, state: null }, parentToolCallId, raw.subarray(0, end).toString('utf8'), descriptor.ids)]
    descriptor.announcedSessionId = descriptor.sessionId
    for (const update of updates) {
      if (update.type === 'agent_message_chunk' && update.content.type === 'text') descriptor.lastText += update.content.text
    }
    if (isTerminalSubagentState(descriptor.metaState) || descriptor.resultStatus) {
      updates.push(...this.converge(descriptor))
    }
    return updates
  }

  private attachWatchers(descriptor: Descriptor, scope: SubagentScope): void {
    if (descriptor.watched || this.disposed) return
    descriptor.watched = true
    const watchSafely = (file: string, callback: () => void): ReturnType<typeof watch> | undefined => {
      if (!existsSync(file)) return undefined
      try { return watch(file, { persistent: false }, callback) } catch { return undefined }
    }
    const refresh = () => this.poll(descriptor, scope)
    if (descriptor.sessionFile) descriptor.watcher = watchSafely(descriptor.sessionFile, refresh)
    descriptor.metaWatcher = watchSafely(descriptor.metaFile, refresh)
    descriptor.timer = setInterval(refresh, POLL_MS)
    descriptor.timer.unref?.()
  }

  private poll(descriptor: Descriptor, scope: SubagentScope): void {
    if (this.disposed || descriptor.converged || this.isReplaying()) return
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
      if (meta.sessionFile && !descriptor.sessionFile) {
        const child = validatedChildFile(scope, meta.sessionFile)
        if (child) {
          descriptor.sessionFile = child.file
          descriptor.sessionId = child.sessionId
          const cwd = readPiSessionFileHeader(child.file)?.cwd
          if (cwd) descriptor.cwd = cwd
          if (!descriptor.watcher && existsSync(child.file)) {
            try { descriptor.watcher = watch(child.file, { persistent: false }, () => this.poll(descriptor, scope)) } catch { /* polling covers it */ }
          }
        }
      }
      if (isTerminalSubagentState(meta.state)) descriptor.terminal = true
    }
    if (descriptor.announcedSessionId !== descriptor.sessionId) {
      // Session id was resolved late (metadata may lag): emit the native declaration now.
      this.emit({ type: 'subagent', sessionId: descriptor.sessionId, title: descriptor.agentId })
      this.emit(this.parentAssociation(descriptor))
      descriptor.announcedSessionId = descriptor.sessionId
    }
    // Session files are created lazily by Pi; attach the watcher once the file appears.
    if (descriptor.sessionFile && existsSync(descriptor.sessionFile)) {
      const header = readPiSessionFileHeader(descriptor.sessionFile)
      if (!header || header.sessionId !== descriptor.sessionId) return
      if (!descriptor.watcher) {
        try { descriptor.watcher = watch(descriptor.sessionFile, { persistent: false }, () => this.poll(descriptor, scope)) } catch { /* polling covers it */ }
      }
      descriptor.cwd = header.cwd
      if (descriptor.startAtEnd) {
        try { descriptor.offset = statSync(descriptor.sessionFile).size } catch { return }
        descriptor.startAtEnd = false
        descriptor.skipFirstUser = false
      }
      this.drain(descriptor)
    }
    if (descriptor.terminal && !this.isReplaying()) {
      for (const update of this.converge(descriptor)) this.emit(update)
      if (!descriptor.foreground) this.onBackgroundFinished()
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
    const meta = childSubagentMeta(descriptor.parentToolCallId, descriptor.agentId, descriptor.sessionId)
    for (const line of body.split(/\r?\n/)) {
      if (!line.trim()) continue
      let entry: unknown
      try { entry = JSON.parse(line) } catch { continue }
      const message = entryMessage(entry)
      if (!message) continue
      if (descriptor.skipFirstUser && message.role === 'user') {
        descriptor.skipFirstUser = false
        continue
      }
      descriptor.skipFirstUser = false
      const updates = piMessageToUpdates(message, {
        nextMessageId: () => descriptor.ids.next(message),
        richToolContent: result => toolResultToContent(result),
        cwd: descriptor.cwd
      })
      for (const update of updates) {
        if (update.type === 'agent_message_chunk') {
          const part = update.content
          if (part.type === 'text') descriptor.lastText += part.text
        }
        this.emit({ ...update, _meta: meta })
      }
    }
  }

  private parentAssociation(descriptor: Descriptor): AgentEvent {
    return {
      type: 'tool_call_update',
      toolCallId: descriptor.parentToolCallId,
      sessionId: descriptor.sessionId,
      _meta: parentSubagentMeta(descriptor.agentId, descriptor.sessionId)
    }
  }

  private converge(descriptor: Descriptor): AgentEvent[] {
    if (descriptor.converged || this.disposed) return []
    descriptor.converged = true
    this.stopWatchers(descriptor)
    const meta = childSubagentMeta(descriptor.parentToolCallId, descriptor.agentId, descriptor.sessionId)
    const metaState = isTerminalSubagentState(descriptor.metaState) ? descriptor.metaState : null
    const state = metaState ?? descriptor.resultStatus ?? descriptor.metaState ?? 'completed'
    const completed = state === 'completed'
    const updates: AgentEvent[] = [
      // Native v2 state snapshot on the child association (mirrors its final state).
      { type: 'subagent', sessionId: descriptor.sessionId, state: 'idle', stopReason: completed ? 'end_turn' : 'error' },
      {
      type: 'turn_state',
      state: 'idle',
      stopReason: completed ? 'end_turn' : 'error',
      _meta: meta
    }]
    // Foreground calls already finish through the normal parent tool_execution_end event.
    if (descriptor.foreground) return updates
    // Background runs finish after the parent tool call returned "running in the background".
    // A root-scope update (without parentToolCallId meta) is what updates that parent step.
    const output = completed
      ? descriptor.lastText.trim() || 'Completed'
      : descriptor.error || descriptor.lastText.trim() || (state === 'stopped' ? 'Stopped' : 'Failed')
    updates.push({
      type: 'tool_call_update',
      toolCallId: descriptor.parentToolCallId,
      status: completed ? 'completed' : 'failed',
      sessionId: descriptor.sessionId,
      ...(output ? { content: [{ type: 'content' as const, content: { type: 'text' as const, text: output } }] } : {}),
      rawOutput: output,
      _meta: parentSubagentMeta(descriptor.agentId, descriptor.sessionId)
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

  backgroundWork(): Array<{ type: 'tool_call'; toolCallId: string }> {
    return [...this.children.values()]
      .filter(child => !child.foreground && !child.converged)
      .map(child => ({ type: 'tool_call', toolCallId: child.parentToolCallId }))
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const descriptor of this.children.values()) this.stopWatchers(descriptor)
    this.children.clear()
  }
}
