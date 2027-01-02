import { randomUUID } from 'node:crypto'
import { AgentError, type AcpClient, type ClientCapabilities, type McpServer } from './contracts.ts'
import type { AgentEvent, BackgroundWorkItem, ContentBlock } from './events.ts'
import {
  type PiRpc,
  SESSION_STATS_TIMEOUT_MS,
  type PiPromptDisposition,
  type PiRpcEvent,
  type PiSessionStats
} from '../../pi-rpc/process.ts'
import type { McpInjectionPlanner } from './mcp-descriptor.ts'
import { maybeAuthRequiredError } from './auth-required.ts'
import { expandSlashCommand, type FileSlashCommand } from './slash-commands.ts'
import { toolResultToContent } from './translate/pi-tools.ts'
import { piMessageToUpdates } from './translate/replay.ts'
import { ToolCallProjector } from './translate/tool-events.ts'
import { customMessageUpdates, piNoticeUpdate } from './translate/custom-messages.ts'
import { handleExtensionUiRequest as translateExtensionUiRequest } from './extension-ui.ts'
import { MessageIds, messageKey } from './translate/message-id.ts'
import { normalizePiAssistantText, normalizePiMessageText, normalizePiThoughtText } from './translate/pi-messages.ts'
import { SubagentBridge, type SubagentCancelTarget, type SubagentInfo } from './subagent-bridge.ts'
import { subagentDetailsFromResult } from './translate/tool-events.ts'

export { toToolKind } from './translate/tool-events.ts'

export type StopReason = 'end_turn' | 'cancelled' | 'error' | 'max_tokens'

type PendingTurn = {
  outcome?: StopReason
  errorMessage?: string
  queued: QueuedTurn
  title?: string
  resolve: (reason: StopReason) => void
  reject: (err: unknown) => void
  /** Whether pi's prompt RPC response (and its disposition) has arrived. */
  acknowledged: boolean
  /** Whether `agent_settled` has been emitted for this turn. */
  settled: boolean
  /** Context-token snapshot taken when the turn started (null on stats failure). */
  preStats: Promise<PiSessionStats | null>
  firstUserTimestamp?: number
  deferred?: { chainId: string; chainIndex: number; deadline?: NodeJS.Timeout }
  checkingSession?: Promise<void>
  enhancement?: 'active' | 'cancelled' | 'error'
  lonewolf?: { chainId: string; chainIndex: number; u1: string; submitting: boolean; deadline?: NodeJS.Timeout }
  cancelDeadline?: NodeJS.Timeout
  completing?: boolean
}

type QueuedTurn = {
  message: string
  images: unknown[]
  title?: string
  resolve: (reason: StopReason) => void
  reject: (err: unknown) => void
  acp?: PromptTurn
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/**
 * Map pi's `stats.contextUsage` to an ACP `usage_update`. Returns null whenever pi
 * reports no trustworthy token count (e.g. `tokens: null` right after compaction) or
 * the values are not usable integers.
 */
function toUsageUpdate(stats: PiSessionStats | null | undefined): AgentEvent | null {
  const used = stats?.contextUsage?.tokens
  const size = stats?.contextUsage?.contextWindow

  if (typeof used !== 'number' || !Number.isSafeInteger(used) || used < 0) return null
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) return null

  return { type: 'usage_update', used, size }
}

export type TurnUsage = { totalTokens: number; inputTokens: number; outputTokens: number }
export type PromptTurn = { prompt: ContentBlock[]; userMessageId?: string; usage?: TurnUsage }

function contextTokens(stats: PiSessionStats | null | undefined): number | null {
  const tokens = stats?.contextUsage?.tokens
  return typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : null
}

/**
 * Derive ordinary ACP `PromptResponse.usage` from pi context snapshots. This is context-growth
 * attribution, not billed API tokens: inputTokens = context at turn start
 * (prior turns included, no cache split), outputTokens = post - pre (assistant
 * output plus tool results), totalTokens = context after the turn. Real cost
 * flows separately via `usage_update.cost`. Returns null when either snapshot
 * is missing or the context shrank (e.g. compaction) - omit rather than
 * mislead.
 */
export function deriveTurnUsage(
  pre: PiSessionStats | null | undefined,
  post: PiSessionStats | null | undefined
): TurnUsage | null {
  const before = contextTokens(pre)
  const after = contextTokens(post)
  if (before === null || after === null || after < before) return null
  return { totalTokens: after, inputTokens: before, outputTokens: after - before }
}

const KEEPALIVE_DEFAULT_INTERVAL_MS = 75_000
const CANCEL_SETTLE_TIMEOUT_MS = 10_000

function keepaliveIntervalMs(): number {
  const raw = Number(process.env.PI_ACP_KEEPALIVE_MS)
  if (!Number.isFinite(raw) || raw < 0) return KEEPALIVE_DEFAULT_INTERVAL_MS
  return raw
}

export class PiAcpSession {
  readonly sessionId: string
  private piSessionId: string
  readonly cwd: string
  readonly mcpServers: McpServer[]
  readonly mcpInjection: McpInjectionPlanner | null
  private readonly clientCapabilities: ClientCapabilities

  private startupInfo: string | null = null
  private startupInfoSent = false
  private initialTitlePending: boolean
  private lastPublishedTitle: string | null | undefined
  private titleUpdateQueue: Promise<void> = Promise.resolve()

  readonly proc: PiRpc
  private readonly conn: AcpClient
  private readonly fileCommands: FileSlashCommand[]
  private readonly subagents: SubagentBridge

  // Used to map abort semantics to ACP stopReason.
  // Applies to the currently running turn.
  private cancelRequested = false

  // Current in-flight turn (if any). Additional prompts are queued.
  private pendingTurn: PendingTurn | null = null
  private readonly turnQueue: QueuedTurn[] = []
  private readonly seenCustomEntries = new Set<string>()
  private interactions = new AbortController()
  private readonly messageIds = new MessageIds()
  private activeMessageId: string | undefined
  private activeMessageKey: string | undefined
  private activeCompactionId: string | undefined
  private compactionVersion = 0
  private manualCompaction = false
  private compactionCancelled = false

  // pi can emit multiple `turn_end` and `agent_end` events for a single user prompt
  // when retry, compaction, or queued continuations run. The session-level prompt
  // completes only when `agent_settled` is emitted.
  private inAgentLoop = false

  private readonly tools: ToolCallProjector
  private readonly pendingToolArgs = new Map<string, { toolName: string; args: unknown }>()
  private hasReportedBackground = false

  // Ensure `session/update` notifications are sent in order and can be awaited
  // before completing a `session/prompt` request.
  private lastEmit: Promise<void> = Promise.resolve()
  private replaying = false
  private replayFinished: Promise<void> = Promise.resolve()
  private finishReplay: (() => void) | undefined
  private readonly replayEvents: AgentEvent[] = []
  private disposed = false
  private disposalReason: StopReason | undefined
  private unsubscribe: (() => void) | undefined
  private keepaliveTimer: NodeJS.Timeout | null = null
  private lastUpdateSentAt = Date.now()

  constructor(opts: {
    sessionId: string
    cwd: string
    mcpServers: McpServer[]
    proc: PiRpc
    conn: AcpClient
    fileCommands?: FileSlashCommand[]
    autoTitle?: boolean
    mcpInjection?: McpInjectionPlanner | null
    clientCapabilities?: ClientCapabilities
    sessionFile?: string | null
    onCancelSubagent?: (target: SubagentCancelTarget) => Promise<void> | void
  }) {
    this.sessionId = this.piSessionId = opts.sessionId
    this.cwd = opts.cwd
    this.mcpServers = opts.mcpServers
    this.mcpInjection = opts.mcpInjection ?? null
    this.clientCapabilities = opts.clientCapabilities ?? {}
    this.proc = opts.proc
    this.conn = opts.conn
    this.fileCommands = opts.fileCommands ?? []
    this.initialTitlePending = opts.autoTitle ?? false
    this.subagents = new SubagentBridge({
      parentSessionId: this.sessionId,
      parentSessionFile: opts.sessionFile ?? null,
      parentCwd: this.cwd,
      emit: update => this.emit(update),
      isReplaying: () => this.replaying,
      onCancelSubagent: opts.onCancelSubagent,
      onBackgroundFinished: () => {
        this.hasReportedBackground = true
        this.emit({
          type: 'turn_state',
          state: this.isTurnActive() ? 'running' : 'idle',
          background: this.backgroundWork()
        })
      }
    })

    this.tools = new ToolCallProjector({
      emit: update => this.emit(this.subagents.linkToolUpdate(update)),
      cwd: this.cwd
    })
    this.unsubscribe = this.proc.onEvent(ev => {
      if (!this.disposed) this.handlePiEvent(ev)
    })
  }

  isTurnActive(): boolean {
    return !this.disposed && (this.isExecutionBusy() || this.turnQueue.length > 0)
  }

  private isExecutionBusy(): boolean {
    return (
      this.pendingTurn !== null || this.inAgentLoop || this.activeCompactionId !== undefined || this.manualCompaction
    )
  }

  isDisposed(): boolean {
    return this.disposed
  }

  seedMessageIds(messages: unknown[]): void {
    this.messageIds.seed(messages)
  }

  messageIdForReplay(message: unknown): string {
    return this.messageIds.next(message)
  }

  async compact(
    customInstructions?: string,
    signal?: AbortSignal
  ): Promise<{ cancelled: true } | { cancelled: false; result: unknown }> {
    if (signal?.aborted) return { cancelled: true }
    if (this.disposed) throw AgentError.invalidParams('Session is closed')
    if (this.isTurnActive()) throw AgentError.invalidParams('Cannot compact while a prompt is active')
    const abort = () => {
      void this.proc.abort().catch(() => {})
    }
    signal?.addEventListener('abort', abort, { once: true })
    this.manualCompaction = true
    this.cancelRequested = false
    const version = this.compactionVersion
    this.handlePiEvent({ type: 'compaction_start', reason: 'manual' })
    this.ensureKeepalive()
    try {
      const result = await this.proc.compact(customInstructions)
      if (this.compactionVersion === version)
        this.handlePiEvent({ type: 'compaction_end', reason: 'manual', result, aborted: signal?.aborted === true })
      await this.flushEmits()
      return this.cancelledLike(signal) ? { cancelled: true } : { cancelled: false, result }
    } catch (error) {
      if (this.compactionVersion === version) {
        this.handlePiEvent({
          type: 'compaction_end',
          reason: 'manual',
          aborted: signal?.aborted === true || this.cancelRequested || this.disposalReason === 'cancelled',
          errorMessage: error instanceof Error ? error.message : String(error)
        })
      }
      await this.flushEmits()
      if (this.cancelledLike(signal)) return { cancelled: true }
      throw error
    } finally {
      signal?.removeEventListener('abort', abort)
      this.manualCompaction = false
      this.startNextTurn()
    }
  }

  dispose(reason: StopReason = 'cancelled'): void {
    if (this.disposed) return
    if (this.activeCompactionId && this.clientCapabilities.session?.compaction != null) {
      this.emit({
        type: 'compaction_update',
        compactionId: this.activeCompactionId,
        status: reason === 'cancelled' ? 'cancelled' : 'failed'
      })
      this.activeCompactionId = undefined
    }
    this.tools.failOutstanding(reason === 'cancelled' ? 'Session closed.' : 'Pi process stopped.')
    this.disposed = true
    this.disposalReason = reason
    this.pendingToolArgs.clear()
    this.subagents.dispose()
    this.stopKeepalive()
    this.interactions.abort()
    this.unsubscribe?.()
    const turn = this.pendingTurn
    clearTimeout(turn?.lonewolf?.deadline)
    clearTimeout(turn?.deferred?.deadline)
    clearTimeout(turn?.cancelDeadline)
    this.pendingTurn = null
    const queued = this.turnQueue.splice(0)
    void this.flushEmits().then(() => {
      turn?.resolve(reason)
      for (const item of queued) item.resolve(reason)
    })
    this.proc.dispose()
    this.mcpInjection?.cleanup()
  }

  setStartupInfo(text: string) {
    this.startupInfo = text
    this.startupInfoSent = false
  }

  /** Surface a fallback that happened before the ACP session existed (e.g. skipped MCP servers). */
  emitMcpInjectionDegraded(): void {
    if (!this.mcpInjection?.degraded) return
    this.emitNotice(
      `MCP injection degraded (${this.mcpInjection.serverNames.length} client server(s)): ${this.mcpInjection.warnings.join('; ')}`,
      'warning'
    )
  }

  /**
   * Best-effort attempt to send startup info outside of a prompt turn.
   * Some clients (e.g. Zed) may only render agent messages once the UI is ready;
   * callers can invoke this shortly after session/new returns.
   */
  sendStartupInfoIfPending(): void {
    if (this.startupInfoSent || !this.startupInfo) return
    this.startupInfoSent = true

    this.emit({
      type: 'agent_message_chunk',
      content: { type: 'text', text: this.startupInfo }
    })
  }

  async prompt(
    message: string,
    images: unknown[] = [],
    title?: string,
    signal?: AbortSignal,
    acp?: PromptTurn
  ): Promise<StopReason> {
    if (this.disposed || signal?.aborted) return 'cancelled'
    // pi RPC mode disables slash command expansion, so we do it here.
    const expandedMessage = expandSlashCommand(message, this.fileCommands)

    let queued!: QueuedTurn
    const abort = () => {
      if (this.pendingTurn?.queued === queued) {
        this.cancelRequested = true
        this.interactions.abort()
        this.tools.failOutstanding('Cancelled.')
        void this.abortTurn().catch(() => {})
      } else {
        const index = this.turnQueue.indexOf(queued)
        if (index < 0) return
        this.turnQueue.splice(index, 1)
        queued.resolve('cancelled')
        this.emitQueueState(Boolean(this.pendingTurn))
      }
    }
    const turnPromise = new Promise<StopReason>((resolve, reject) => {
      queued = { message: expandedMessage, images, title, resolve, reject, acp }
      signal?.addEventListener('abort', abort, { once: true })

      // If a turn is already running, enqueue.
      if (this.isExecutionBusy()) {
        this.turnQueue.push(queued)
        this.ensureKeepalive()

        // Best-effort: notify client that a prompt was queued.
        // Rendering idle-time messages depends on client support.
        this.emitNotice(`Queued message (position ${this.turnQueue.length}).`)

        // Also publish queue depth via session info metadata.
        // This also not visible in the client
        this.emitQueueState(true)

        return
      }

      // No turn is running; start immediately.
      this.startTurn(queued)
    })

    try {
      return await turnPromise
    } finally {
      signal?.removeEventListener('abort', abort)
    }
  }

  async cancel(): Promise<void> {
    // Cancel current and clear any queued prompts.
    this.cancelRequested = true
    this.interactions.abort()
    this.tools.failOutstanding('Cancelled.')

    if (this.turnQueue.length) {
      const queued = this.turnQueue.splice(0, this.turnQueue.length)
      for (const t of queued) t.resolve('cancelled')

      this.emitQueueState(Boolean(this.pendingTurn))
    }

    await this.abortTurn()
  }

  private armCancelDeadline(turn: PendingTurn | null): void {
    if (!turn || turn.cancelDeadline) return
    turn.cancelDeadline = setTimeout(() => {
      if (this.pendingTurn === turn && !turn.completing) {
        process.stderr.write(`[pi-acp] session ${this.sessionId}: cancel timed out waiting for agent_settled; terminating Pi process\n`)
        this.dispose('cancelled')
      }
    }, CANCEL_SETTLE_TIMEOUT_MS).unref()
  }

  private async abortTurn(): Promise<void> {
    this.armCancelDeadline(this.pendingTurn)
    const gate = this.pendingTurn?.lonewolf
    // Pi's abort alone is a no-op while the deferred U2 input is in preflight.
    const revoke = gate && this.proc.prompt(`/lonewolf cancel-submission ${gate.chainId} ${gate.chainIndex} ${gate.u1}`, [], 5000)
    await Promise.all([revoke, this.proc.abort(), this.pendingTurn?.checkingSession])
  }

  wasCancelRequested(): boolean {
    return this.cancelRequested
  }

  async setSessionName(name: string): Promise<void> {
    this.initialTitlePending = false
    return this.enqueueTitleUpdate(async () => {
      await this.proc.setSessionName(name)
      await this.publishTitle(name)
    })
  }

  private enqueueTitleUpdate(update: () => Promise<void>): Promise<void> {
    const result = this.titleUpdateQueue.then(update)
    this.titleUpdateQueue = result.catch(() => {})
    return result
  }

  publishTitle(title: string | null, updatedAt: string | null = new Date().toISOString()): Promise<void> {
    if (this.lastPublishedTitle === title) return this.lastEmit
    this.lastPublishedTitle = title
    this.emit({
      type: 'session_info_update',
      title,
      ...(updatedAt ? { updatedAt } : {})
    })
    return this.lastEmit
  }

  private async maybeAutoTitle(title?: string): Promise<void> {
    if (!this.initialTitlePending || !title) return
    this.initialTitlePending = false

    try {
      await this.enqueueTitleUpdate(async () => {
        const state = (await this.proc.getState()) as { sessionName?: unknown } | null
        const currentTitle = typeof state?.sessionName === 'string' ? state.sessionName.trim() : ''
        if (currentTitle) {
          this.publishTitle(currentTitle)
          return
        }
        if (this.lastPublishedTitle) return

        await this.proc.setSessionName(title)
        this.publishTitle(title)
      })
    } catch {
      // Auto-titling is best-effort and must not fail the completed prompt.
    }
  }

  beginReplay(): void {
    if (this.replaying) return
    this.replaying = true
    this.replayFinished = new Promise(resolve => { this.finishReplay = resolve })
  }

  waitForReplay(): Promise<void> {
    return this.replayFinished
  }

  backgroundWork(): BackgroundWorkItem[] {
    const items = this.subagents.backgroundWork()
    if (items.length > 0) this.hasReportedBackground = true
    return items
  }

  /** Once a session has reported background work, every subsequent state_update carries the snapshot (including `[]`). */
  backgroundSnapshot(): { background?: BackgroundWorkItem[] } {
    const items = this.backgroundWork()
    return this.hasReportedBackground ? { background: items } : {}
  }

  getSubagentInfo(sessionId: string): SubagentInfo | null {
    return this.subagents.getSubagentInfo(sessionId)
  }

  cancelSubagent(sessionId: string): Promise<boolean> {
    return this.subagents.cancelSubagent(sessionId)
  }

  backgroundDeclarations(): AgentEvent[] {
    return this.subagents.backgroundDeclarations()
  }

  replayMessage(message: unknown): AgentEvent[] {
    return piMessageToUpdates(message, {
      resetContent: true,
      nextMessageId: item => this.messageIdForReplay(item),
      richToolContent: result => toolResultToContent(result),
      cwd: this.cwd
    }).map(update => this.subagents.linkToolUpdate(update))
  }

  restoreSavedSubagents(): void {
    this.subagents.restoreSavedSubagents()
  }

  replaySubagent(parentToolCallId: string | undefined, result: unknown, includeHistory = true): AgentEvent[] {
    return this.subagents.replay(parentToolCallId, result, includeHistory)
  }

  replayWorkflow(parentToolCallId: string, result: unknown, includeHistory = true): AgentEvent[] {
    return this.subagents.replayWorkflow(parentToolCallId, result, includeHistory)
  }

  async endReplay(): Promise<void> {
    this.replaying = false
    for (const update of this.replayEvents.splice(0)) this.emit(update)
    await this.flushEmits()
    this.finishReplay?.()
    this.finishReplay = undefined
  }

  private emit(update: AgentEvent, targetSessionId?: string): void {
    if (this.disposed) return
    const routed = targetSessionId && targetSessionId !== this.sessionId && !update.targetSessionId
      ? { ...update, targetSessionId }
      : update
    if (this.replaying) {
      this.replayEvents.push(routed)
      return
    }
    this.lastUpdateSentAt = Date.now()
    // Serialize update delivery.
    this.lastEmit = this.lastEmit
      .then(() =>
        this.conn.sessionUpdate({
          sessionId: this.sessionId,
          update: routed
        })
      )
      .catch(() => {
        // Ignore notification errors (client may have gone away). We still want
        // prompt completion.
      })
  }

  private async flushEmits(): Promise<void> {
    await this.lastEmit
  }

  /**
   * Best-effort: publish the real pi context-window occupancy as ACP `usage_update`.
   * Queued updates are flushed even when the stats query fails or times out, so callers
   * can await this before resolving `session/prompt`.
   */
  async publishContextUsage(): Promise<PiSessionStats | null> {
    let stats: PiSessionStats | null = null
    try {
      // Older/stubbed pi processes may not expose the stats RPC at all.
      if (typeof this.proc.getSessionStats === 'function') {
        stats = await this.proc.getSessionStats(SESSION_STATS_TIMEOUT_MS)
        const update = toUsageUpdate(stats)
        if (update) this.emit(update)
      }
    } catch {
      // Context usage is auxiliary; never fail or delay the turn because of it.
    }

    await this.flushEmits()
    return stats
  }

  private handleLonewolfCheckpoint(entry: Record<string, unknown> | undefined): void {
    const turn = this.pendingTurn
    if (!turn || turn.completing || entry?.type !== 'custom') return
    const data = record(entry.data)
    const chainIndex = data?.chainIndex
    const chainId = data?.chainId
    if (typeof chainIndex !== 'number' || !Number.isInteger(chainIndex) || chainIndex < 1 ||
        typeof chainId !== 'string' || !/^[a-z0-9-]+$/.test(chainId)) return
    if (entry.customType === 'pi-tachikoma:lonewolf-deferred' && data?.sessionId === this.piSessionId) {
      const key = `deferred:${this.piSessionId}:${entry.id}`
      if (turn.lonewolf || typeof entry.id !== 'string' || this.seenCustomEntries.has(key)) return
      this.seenCustomEntries.add(key)
      turn.deferred = { chainId, chainIndex }
      return
    }
    const stage = record(data?.enhancement)
    if (entry.customType !== 'pi-tachikoma:lonewolf-state' || !data?.enabled || !stage) return
    const { phase, u1, sessionId } = stage
    const gate = turn.lonewolf
    if (!gate) {
      // Native messages emit message_end *before* persistence, not entry_appended.
      // Join the first live timestamp to its native ID once, then use IDs only.
      if (turn.enhancement || data.phase !== 'running' || phase !== 'enhancing' || turn.firstUserTimestamp === undefined ||
          stage.u1Timestamp !== turn.firstUserTimestamp || typeof sessionId !== 'string' || !sessionId ||
          typeof u1 !== 'string' || !/^[\w-]+$/.test(u1)) return
      if (turn.deferred && (turn.deferred.chainId !== chainId || turn.deferred.chainIndex !== chainIndex)) return
      const key = `lonewolf:${sessionId}:${chainId}:${chainIndex}:${u1}`
      if (this.seenCustomEntries.has(key)) return
      if (sessionId !== this.piSessionId) {
        // The ACP id stays stable across newSession(). Only this RPC process can attest the replacement.
        turn.checkingSession = this.proc.getState(SESSION_STATS_TIMEOUT_MS).catch(() => null).then(state => {
          turn.checkingSession = undefined
          if (this.pendingTurn !== turn) return
          if (!state) return this.dispose('error')
          if (record(state)?.sessionId !== sessionId) return
          this.piSessionId = sessionId
          this.handleLonewolfCheckpoint(entry)
        })
        return
      }
      this.seenCustomEntries.add(key)
      turn.deferred = undefined
      turn.enhancement = 'active'
      turn.lonewolf = { chainId, chainIndex, u1, submitting: false }
      if (this.cancelRequested) void this.abortTurn().catch(() => {})
      return
    }
    if (sessionId !== this.piSessionId || gate.chainId !== chainId || gate.chainIndex !== chainIndex || gate.u1 !== u1) return
    const handoff = data.phase === 'handoff_required' || data.phase === 'handoff_ready'
    if (!handoff && phase === 'submitting') {
      gate.submitting = true
      return
    }
    if (!handoff && phase === 'executing' && gate.submitting && typeof stage.u2 === 'string' && stage.u2 !== u1) {
      turn.settled = false
    } else if (!handoff && (phase === 'cancelled' || phase === 'submission_unconfirmed')) {
      turn.enhancement = phase === 'cancelled' ? 'cancelled' : 'error'
      turn.outcome = turn.enhancement
      turn.errorMessage = 'Lonewolf submission was not confirmed.'
      if (stage.awaitSettlement) turn.settled = false
    } else if (!handoff) return
    clearTimeout(gate.deadline)
    turn.lonewolf = undefined
    if (turn.settled) void this.completeTurn(turn)
  }

  private async settleTurn(aborted = false): Promise<void> {
    this.inAgentLoop = false
    const turn = this.pendingTurn
    if (!turn) {
      await this.publishContextUsage()
      this.startNextTurn()
      return
    }
    turn.settled = true
    if (!aborted && turn.deferred && !turn.deferred.deadline) {
      const pending = turn.deferred
      turn.firstUserTimestamp = undefined
      turn.enhancement = undefined
      pending.deadline = setTimeout(() => {
        if (this.pendingTurn === turn && turn.deferred === pending) this.dispose('error')
      }, 35_000).unref()
      return
    }
    clearTimeout(turn.deferred?.deadline)
    turn.deferred = undefined
    const gate = turn.lonewolf
    if (!aborted && gate?.submitting) {
      // The extension expires delivery at 30s. A lost terminal checkpoint must
      // not hang ACP or let a late run execute against the next queued prompt.
      gate.deadline ??= setTimeout(() => {
        if (this.pendingTurn === turn && turn.lonewolf === gate) this.dispose('error')
      }, 35_000).unref()
      return
    }
    if (gate) {
      clearTimeout(gate.deadline)
      turn.lonewolf = undefined
      turn.outcome = aborted ? 'cancelled' : 'error'
      turn.errorMessage = 'Lonewolf enhancement ended without a submission.'
    } else if (aborted && turn.outcome !== 'error') turn.outcome = 'cancelled'
    await this.completeTurn(turn)
  }

  private async completeTurn(turn: PendingTurn): Promise<void> {
    if (turn.checkingSession) await turn.checkingSession
    if (this.pendingTurn !== turn || turn.completing || !turn.acknowledged || turn.lonewolf || turn.deferred) return
    turn.completing = true
    clearTimeout(turn.cancelDeadline)
    turn.cancelDeadline = undefined
    this.tools.failOutstanding(this.cancelRequested ? 'Cancelled.' : 'Turn ended before the tool completed.')
    // Ensure all updates derived from pi events (plus the final usage update) are
    // delivered before we resolve the ACP `session/prompt` request.
    const postStats = await this.publishContextUsage()
    if (this.pendingTurn !== turn) return
    this.pendingTurn = null
    if (this.cancelRequested || turn.outcome === 'cancelled') turn.resolve('cancelled')
    else if (turn.outcome === 'error') {
      const error = new Error(turn.errorMessage || 'Pi provider failed')
      turn.reject(
        maybeAuthRequiredError(error, this.clientCapabilities) ??
          AgentError.internalError({ reason: 'pi_error' }, error.message)
      )
    } else {
      // The turn-start snapshot runs concurrently with the turn; race it with the same
      // auxiliary budget so a hanging stats call can never block prompt resolution.
      const preStats = await Promise.race([
        turn.preStats,
        new Promise<null>(resolve => {
          const timer = setTimeout(resolve, SESSION_STATS_TIMEOUT_MS, null)
          timer.unref?.()
        })
      ])
      // A1 may be removed from the execution context. Only cumulative model
      // counters capture its usage as well as U2's (including cache tokens).
      let usage = deriveTurnUsage(preStats, postStats)
      if (turn.enhancement) {
        const totalTokens = (postStats?.tokens?.total ?? NaN) - (preStats?.tokens?.total ?? NaN)
        const outputTokens = (postStats?.tokens?.output ?? NaN) - (preStats?.tokens?.output ?? NaN)
        if (Number.isSafeInteger(totalTokens) && Number.isSafeInteger(outputTokens) && totalTokens >= outputTokens && outputTokens >= 0) {
          usage = { totalTokens, inputTokens: totalTokens - outputTokens, outputTokens }
        }
      }
      if (usage && turn.queued.acp) turn.queued.acp.usage = usage
      turn.resolve(turn.outcome ?? 'end_turn')
    }
    this.startNextTurn()
  }

  private startNextTurn(): void {
    if (this.disposed) return
    if (this.isExecutionBusy()) return
    const next = this.turnQueue.shift()
    if (next) {
      this.startTurn(next)
    } else {
      this.emitQueueState(false)
    }
  }

  private startTurn(t: QueuedTurn): void {
    this.cancelRequested = false
    this.inAgentLoop = false
    this.activeMessageId = undefined
    this.activeMessageKey = undefined
    if (this.interactions.signal.aborted) this.interactions = new AbortController()
    this.ensureKeepalive()

    const turn: PendingTurn = {
      queued: t,
      acknowledged: false,
      settled: false,
      title: t.title,
      resolve: t.resolve,
      reject: t.reject,
      preStats: Promise.resolve(null)
    }
    this.pendingTurn = turn
    // Snapshot context tokens at turn start so per-turn usage can be derived at completion.
    turn.preStats =
      typeof this.proc.getSessionStats === 'function'
        ? this.proc.getSessionStats(SESSION_STATS_TIMEOUT_MS).catch(() => null)
        : Promise.resolve(null)
    void this.maybeAutoTitle(t.title)

    // Publish queue depth (0 because we're starting the turn now).
    this.emitQueueState(true)

    // A `handled` disposition means pi answered the prompt without starting an agent
    // loop (e.g. an extension command); such turns complete on the RPC response instead
    // of waiting for `agent_settled`, which would never arrive.
    const acceptDisposition = (disposition: PiPromptDisposition | undefined) => {
      if (this.pendingTurn !== turn || turn.acknowledged) return
      turn.acknowledged = true
      if (disposition === 'started' || disposition === 'queued') turn.settled = false
      if (disposition === 'handled' || turn.settled) void this.completeTurn(turn)
    }

    // Kick off pi, but completion is determined by pi events, not the RPC response.
    // The prompt RPC only acknowledges acceptance; retry, compaction, or queued
    // continuations may emit multiple `agent_end` events before `agent_settled`.
    this.proc
      .prompt(t.message, t.images, undefined, acceptDisposition)
      .then(acceptDisposition)
      .catch(async err => {
        // If the subprocess errors before we get `agent_settled`, treat as error unless cancelled.
        // Also ensure we flush any already-enqueued updates first.
        if (this.pendingTurn !== turn) return
        this.tools.failOutstanding(this.cancelRequested ? 'Cancelled.' : 'Pi prompt failed.')
        await this.flushEmits()
        // If this looks like an auth/config issue, surface AUTH_REQUIRED so clients can offer terminal login.
        if (this.pendingTurn !== turn) return
        const authErr = maybeAuthRequiredError(err, this.clientCapabilities)
        this.pendingTurn = null
        if (this.cancelRequested) turn.resolve('cancelled')
        else if (authErr) turn.reject(authErr)
        else turn.resolve(this.cancelRequested ? 'cancelled' : 'error')
        for (const queued of this.turnQueue.splice(0)) queued.resolve('error')

        // If the prompt failed, do not automatically proceed—pi may be unhealthy.
        // But we still clear the queueDepth metadata.
        this.emitQueueState(false)
        void err
      })
  }

  private ensureKeepalive(): void {
    if (this.keepaliveTimer || this.disposed) return
    const interval = keepaliveIntervalMs()
    if (interval <= 0) return
    this.keepaliveTimer = setInterval(
      () => {
        if (!this.isTurnActive()) {
          this.stopKeepalive()
          return
        }
        if (Date.now() - this.lastUpdateSentAt >= interval) {
          this.emitQueueState(true, true)
        }
      },
      Math.max(250, Math.round(interval / 3))
    )
    this.keepaliveTimer.unref?.()
  }

  private stopKeepalive(): void {
    if (!this.keepaliveTimer) return
    clearInterval(this.keepaliveTimer)
    this.keepaliveTimer = null
  }

  /** Whether the current interaction should resolve as cancelled, from any of the abort sources. */
  private cancelledLike(signal?: AbortSignal): boolean {
    return signal?.aborted || this.cancelRequested || this.disposalReason === 'cancelled' || this.compactionCancelled
  }

  private emitQueueState(running: boolean, keepalive = false): void {
    this.emit({
      type: 'session_info_update',
      _meta: {
        piAcp: { queueDepth: this.turnQueue.length, running, ...(keepalive ? { keepalive: true } : {}) }
      }
    })
  }

  private emitNotice(title: string, severity: 'info' | 'warning' | 'error' = 'info'): void {
    this.emit(piNoticeUpdate(title, severity, this.clientCapabilities.session?.notices != null))
  }

  /** Render a pi custom (extension) message as labeled transcript output. */
  emitCustomMessage(message: unknown): void {
    const updates = customMessageUpdates(message)
    for (const update of updates) this.emit(update)
    // Live events and persisted entries can describe the same custom message;
    // record the live id so entry_appended dedups it later.
    if (updates.length > 0) {
      const id = (message as { id?: unknown })?.id
      if (typeof id === 'string' && id) this.seenCustomEntries.add(id)
    }
    if (typeof message === 'object' && message !== null && !Array.isArray(message)) {
      const record = message as Record<string, unknown>
      if (record.customType === 'pi-tachikoma:agent-result') {
        const details = typeof record.details === 'object' && record.details !== null
          ? (record.details as Record<string, unknown>)
          : undefined
        const agentId = typeof details?.agentId === 'string' ? details.agentId : undefined
        const contentText = normalizePiMessageText(record.content)
        if (agentId && contentText) this.subagents.onAgentResultMessage(agentId, contentText)
      }
    }
  }

  private handlePiEvent(ev: PiRpcEvent) {
    const type = String((ev as any).type ?? '')
    const current = this.pendingTurn
    if (current?.checkingSession && type !== 'pi_acp_process_error') {
      // Preserve wire order, including settlement, while the replacement ID is verified.
      void current.checkingSession.then(() => { if (current === this.pendingTurn) this.handlePiEvent(ev) })
      return
    }
    const toolCallId = typeof ev.toolCallId === 'string' ? ev.toolCallId : undefined
    if (type.startsWith('tool_execution_') && toolCallId && this.tools.isTerminal(toolCallId)) return

    switch (type) {
      case 'message_start': {
        const key = messageKey(ev.message)
        const messageId = this.messageIds.next(ev.message)
        // Pi assigns the stored timestamp here. Only the first user message belongs to this prompt.
        const acp = this.pendingTurn?.queued.acp
        if (key?.startsWith('user:') && acp && !acp.userMessageId) {
          acp.userMessageId = messageId
          this.emit({ type: 'user_message', messageId, content: acp.prompt })
        } else if (key?.startsWith('assistant:')) {
          this.activeMessageKey = key
          this.activeMessageId = messageId
        }
        break
      }

      case 'message_end': {
        const message =
          typeof ev.message === 'object' && ev.message !== null ? (ev.message as Record<string, unknown>) : undefined
        if (message?.role === 'assistant') {
          const messageId = this.activeMessageId ?? this.messageIds.next(message)
          const text = normalizePiAssistantText(message.content)
          const thought = normalizePiThoughtText(message.content)
          if (text) this.emit({ type: 'agent_message', messageId, content: [{ type: 'text', text }] })
          if (thought) this.emit({ type: 'agent_thought', messageId: `${messageId}:thought`, content: [{ type: 'text', text: thought }] })
        }
        const turn = this.pendingTurn
        if (message?.role === 'user' && turn && typeof message.timestamp === 'number') {
          turn.firstUserTimestamp ??= message.timestamp
        }
        // Pi can still emit an aborted assistant after we reject an invalid U2.
        if (message?.role === 'assistant' && turn && !turn.lonewolf && (!turn.enhancement || turn.enhancement === 'active')) {
          turn.outcome =
            message.stopReason === 'error'
              ? 'error'
              : message.stopReason === 'aborted'
                ? 'cancelled'
                : message.stopReason === 'length'
                  ? 'max_tokens'
                  : 'end_turn'
          turn.errorMessage =
            message.stopReason === 'error' && typeof message.errorMessage === 'string'
              ? message.errorMessage
              : undefined
        }
        if (messageKey(ev.message)?.startsWith('assistant:')) {
          this.activeMessageId = undefined
          this.activeMessageKey = undefined
        }
        this.emitCustomMessage(ev.message)
        break
      }

      case 'entry_appended': {
        // Extension context messages can also arrive as persisted entries;
        // the id guard keeps a message from rendering twice.
        const rawEntry = (ev as { entry?: unknown }).entry
        const entry =
          typeof rawEntry === 'object' && rawEntry !== null ? (rawEntry as Record<string, unknown>) : undefined
        this.handleLonewolfCheckpoint(entry)
        const id = typeof entry?.id === 'string' ? entry.id : undefined
        if (entry?.type === 'custom_message' && id && !this.seenCustomEntries.has(id)) {
          this.seenCustomEntries.add(id)
          this.emitCustomMessage({ ...entry, role: 'custom' })
        }
        break
      }

      case 'pi_acp_process_error': {
        this.emitNotice(typeof ev.message === 'string' ? ev.message : 'Pi process stopped.', 'error')
        this.tools.failOutstanding('Pi process stopped.')
        this.dispose('error')
        break
      }
      case 'session_info_changed': {
        const name = (ev as { name?: unknown }).name
        if (typeof name === 'string' || name === undefined) this.publishTitle(name ?? null)
        break
      }

      case 'message_update': {
        const ame = ev.assistantMessageEvent as Record<string, unknown> | undefined
        const key = messageKey(ev.message)
        if (!this.activeMessageId || (key && key !== this.activeMessageKey)) {
          this.activeMessageId = this.messageIds.next(ev.message)
          this.activeMessageKey = key
        }

        // Stream assistant text.
        if (ame?.type === 'text_delta' && typeof ame.delta === 'string') {
          this.emit({
            type: 'agent_message_chunk',
            messageId: this.activeMessageId,
            content: { type: 'text', text: ame.delta } satisfies ContentBlock
          })
          break
        }

        if (ame?.type === 'thinking_delta' && typeof ame.delta === 'string') {
          this.emit({
            type: 'agent_thought_chunk',
            messageId: `${this.activeMessageId}:thought`,
            content: { type: 'text', text: ame.delta } satisfies ContentBlock
          })
          break
        }

        // Surface tool calls ASAP so clients (e.g. Zed) can show a tool-in-use/loading UI
        // while the model is still streaming tool call args.
        if (ame && (ame.type === 'toolcall_start' || ame.type === 'toolcall_delta' || ame.type === 'toolcall_end')) {
          this.tools.onStreamed(ame)
          break
        }

        // Ignore other delta/event types for now.
        break
      }

      case 'tool_execution_start': {
        if (ev.toolCallId && (ev.toolName === 'Agent' || ev.toolName === 'SendMessage')) {
          this.pendingToolArgs.set(String(ev.toolCallId), { toolName: String(ev.toolName), args: ev.args })
        }
        this.tools.onStart(ev)
        break
      }

      case 'tool_execution_update': {
        const callId = ev.toolCallId ? String(ev.toolCallId) : null
        if (ev.toolName === 'Agent' && callId) {
          const pending = this.pendingToolArgs.get(callId)
          const promptArg = pending?.toolName === 'Agent' && typeof (pending.args as { prompt?: unknown } | null)?.prompt === 'string'
            ? (pending.args as { prompt: string }).prompt
            : undefined
          // Declare the child before emitting any tool update referencing it.
          this.subagents.onToolResult(callId, ev.partialResult, false, promptArg)
        }
        this.tools.onUpdate(ev)
        break
      }

      case 'tool_execution_end': {
        const callId = ev.toolCallId ? String(ev.toolCallId) : null
        const pending = callId ? this.pendingToolArgs.get(callId) : undefined
        if (callId) this.pendingToolArgs.delete(callId)
        const childCallId = ev.toolName === 'Agent' && callId ? callId : null
        const promptArg = pending?.toolName === 'Agent' && typeof (pending.args as { prompt?: unknown } | null)?.prompt === 'string'
          ? (pending.args as { prompt: string }).prompt
          : undefined
        const background = subagentDetailsFromResult(ev.result)?.status === 'async_launched'
        // Declare before parent tool updates; drain foreground before parent end and background after launch result.
        if (childCallId && !background) this.subagents.onToolResult(childCallId, ev.result, false, promptArg)
        else if (childCallId && background) this.subagents.declareToolResult(childCallId, ev.result, promptArg)
        this.tools.onEnd(ev)
        if (childCallId && background) {
          this.subagents.onToolResult(childCallId, ev.result, false, promptArg)
          this.backgroundWork()
        } else if (ev.toolName === 'Workflow' && callId && !ev.isError) {
          this.subagents.onWorkflowResult(callId, ev.result)
        } else if (ev.toolName === 'SendMessage' && callId && !ev.isError) {
          this.subagents.onSendMessage(callId, pending?.args, ev.result)
          this.backgroundWork()
        }
        break
      }

      case 'extension_ui_request': {
        const rawSid = typeof ev.sessionId === 'string' ? ev.sessionId : undefined
        const targetSessionId = rawSid && this.subagents.getSubagentInfo(rawSid) ? rawSid : this.sessionId
        void translateExtensionUiRequest(ev, {
          sessionId: targetSessionId,
          conn: this.conn,
          clientCapabilities: this.clientCapabilities,
          signal: this.interactions.signal,
          sendResponse: response => this.proc.sendExtensionUiResponse(response),
          emit: update => this.emit(update, targetSessionId)
        }).catch(() => {})
        break
      }

      case 'auto_retry_start': {
        this.emitNotice(formatAutoRetryMessage(ev))
        break
      }

      case 'auto_retry_end': {
        this.emitNotice('Retry finished, resuming.')
        break
      }

      case 'compaction_start':
      case 'auto_compaction_start': {
        if (this.activeCompactionId) break
        this.compactionCancelled = false
        this.activeCompactionId = randomUUID()
        if (this.clientCapabilities.session?.compaction != null) {
          this.emit({
            type: 'compaction_update',
            compactionId: this.activeCompactionId,
            status: 'in_progress'
          })
          break
        }
        this.emitNotice(
          ev.reason === 'manual' ? 'Compacting context...' : 'Context nearing limit, running automatic compaction...'
        )
        break
      }

      case 'compaction_end':
      case 'auto_compaction_end': {
        this.compactionVersion++
        this.compactionCancelled = ev.aborted === true
        if (this.clientCapabilities.session?.compaction != null) {
          const result =
            typeof ev.result === 'object' && ev.result !== null ? (ev.result as Record<string, unknown>) : undefined
          const error = typeof ev.errorMessage === 'string' && ev.errorMessage ? ev.errorMessage : undefined
          const summary = typeof result?.summary === 'string' ? result.summary : undefined
          this.emit({
            type: 'compaction_update',
            compactionId: this.activeCompactionId ?? randomUUID(),
            status: ev.aborted === true ? 'cancelled' : error ? 'failed' : 'completed',
            ...(summary !== undefined ? { summary: [{ type: 'text', text: summary }] } : {}),
            ...(error && ev.aborted !== true ? { error } : {})
          })
          this.activeCompactionId = undefined
          break
        }
        this.activeCompactionId = undefined
        if (ev.aborted === true) this.emitNotice('Compaction cancelled.')
        else if (typeof ev.errorMessage === 'string' && ev.errorMessage)
          this.emitNotice(`Compaction failed: ${ev.errorMessage}`, 'error')
        else this.emitNotice('Automatic compaction finished; context was summarized to continue the session.')
        break
      }

      case 'agent_start': {
        this.inAgentLoop = true
        if (current?.deferred) clearTimeout(current.deferred.deadline)
        if (current?.lonewolf || current?.deferred) current.settled = false
        break
      }

      case 'turn_end': {
        // pi uses `turn_end` for sub-steps (e.g. tool_use) and will often start another turn.
        // Do NOT resolve the ACP `session/prompt` here; wait for `agent_settled`.
        break
      }

      case 'agent_end': {
        // One low-level run ended. Pi may still retry, compact, or process a queued
        // continuation, so keep the ACP turn open until `agent_settled`.
        this.inAgentLoop = false
        break
      }

      case 'agent_settled': {
        void this.settleTurn(ev.aborted === true)
        break
      }

      default:
        break
    }
  }
}

function formatAutoRetryMessage(ev: PiRpcEvent): string {
  const attempt = Number((ev as any).attempt)
  const maxAttempts = Number((ev as any).maxAttempts)
  const delayMs = Number((ev as any).delayMs)

  if (!Number.isFinite(attempt) || !Number.isFinite(maxAttempts) || !Number.isFinite(delayMs)) {
    return 'Retrying...'
  }

  let delaySeconds = Math.round(delayMs / 1000)
  if (delayMs > 0 && delaySeconds === 0) delaySeconds = 1

  return `Retrying (attempt ${attempt}/${maxAttempts}, waiting ${delaySeconds}s)...`
}
