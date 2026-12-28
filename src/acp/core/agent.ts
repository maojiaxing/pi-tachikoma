import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { existsSync, unlinkSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import {
  AgentError,
  type AcpClient,
  type AgentInfo,
  type ClientCapabilities,
  type McpServer,
  type PromptResponse,
  type PromptResult,
  type SessionInfo
} from './contracts.ts'
import type { AgentEvent, ConfigOption, ContentBlock, EventStopReason } from './events.ts'
import { getAuthMethods } from './auth.ts'
import { SessionManager } from './session-manager.ts'
import type { PiAcpSession, PromptTurn } from './session.ts'
import type { SubagentInfo, SubagentStateSnapshot } from './subagent-bridge.ts'
import { SessionStore } from './session-store.ts'
import { PiRpcProcess } from '../../pi-rpc/process.ts'
import { piMessagesList, piModelsList, piStateSessionFile, piStateSessionId } from '../../pi-rpc/views.ts'
import {
  listPiSessions,
  findPiSession,
  findNestedPiSessionFile,
  hasLinkedSessionPath,
  isNestedPiSessionFile,
  isValidSessionId,
  readPiSessionTitle,
  readPiSessionConfigSelection,
  appendPiSessionTitle
} from './pi-sessions.ts'
import { deletePiSessionFiles } from './session-deletion.ts'
import { subagentDetailsFromResult, workflowDetailsFromResult } from './translate/tool-events.ts'
import { promptToPiMessage, promptToSessionTitle } from './translate/prompt.ts'
import { loadSlashCommands, parseCommandArgs, toAvailableCommands, type FileSlashCommand } from './slash-commands.ts'
import { prepareMcpInjection } from './mcp-descriptor.ts'
import { getEnableSkillCommands, getQuietStartup, getDefaultModelSettings } from './pi-settings.ts'
import { toAvailableCommandsFromPiGetCommands } from './pi-commands.ts'
import { maybeAuthRequiredError } from './auth-required.ts'
import { RespawnGuard } from './respawn-guard.ts'
import { buildMcpStartupSection, buildStartupInfo, buildUpdateNotice } from './startup-info.ts'
import {
  emitConfigOptionsUpdate,
  getSessionConfiguration,
  applyInitialConfigOptions,
  MODEL_CONFIG_ID,
  setSessionModel,
  THOUGHT_LEVEL_CONFIG_ID
} from './session-config.ts'
import { getModelCatalog, recordExactThinking } from './catalog.ts'
import { builtinAvailableCommands, mergeCommands, runBuiltinCommand } from './builtin-commands.ts'

export type SessionSetupParams = {
  cwd: string
  mcpServers?: McpServer[]
  configOptions?: Array<{ configId: string; type: string; value: unknown }>
  additionalDirectories?: string[] | null
  _meta?: Record<string, unknown> | null
}

export type NewSessionParams = SessionSetupParams
export type LoadSessionParams = SessionSetupParams & { sessionId: string }
export type ResumeSessionParams = SessionSetupParams & { sessionId: string; replayFrom?: { type: string } | null }
export type ForkSessionParams = SessionSetupParams & { sessionId: string }
export type SessionIdParams = { sessionId: string }
export type ListSessionsParams = { cwd?: string | null; cursor?: string | null }
export type PromptParams = {
  sessionId: string
  prompt: ContentBlock[]
  idempotencyKey?: string | null
  _meta?: Record<string, unknown> | null
}
export type SetSessionModeParams = { sessionId: string; modeId: string }
export type SetSessionConfigOptionParams = { sessionId: string; configId: string; value: unknown }

function checkInitialConfig(params: SessionSetupParams): void {
  if (params.configOptions === undefined) return
  if (!Array.isArray(params.configOptions)) throw AgentError.invalidParams('configOptions must be an array')
  const ids = new Set<string>()
  for (const item of params.configOptions) {
    if (!item || typeof item !== 'object' || typeof item.configId !== 'string' || !item.configId ||
        typeof item.type !== 'string' || !('value' in item) || ids.has(item.configId)) {
      throw AgentError.invalidParams('configOptions entries must have unique configId, type, and value fields')
    }
    ids.add(item.configId)
  }
}

/**
 * pi supports a single working directory per session; additionalDirectories is
 * accepted (per the ACP extensibility rule) but cannot be honored, so warn
 * instead of failing the request. The capability is never advertised.
 */
function warnAdditionalDirectories(method: string, dirs: unknown): void {
  if (Array.isArray(dirs) && dirs.length > 0) {
    process.stderr
      .write(`[pi-acp] ${method}: additionalDirectories is not supported by pi; ignoring ${dirs.length} path(s)
`)
  }
}

function backgroundSnapshot(session: PiAcpSession | undefined) {
  if (typeof session?.backgroundSnapshot === 'function') return session.backgroundSnapshot()
  const background = session?.backgroundWork?.() ?? []
  return background.length ? { background } : {}
}

async function restoreMessagesWithSubagents(
  session: PiAcpSession,
  messages: unknown[],
  emit?: (update: AgentEvent) => Promise<void>
): Promise<Set<string>> {
  // Replaying allocates IDs as it walks the messages. A silent resume only seeds the counters.
  session.seedMessageIds(emit ? [] : messages)
  const replayed = new Set<string>()
  const children = new Set<string>()
  let compacted = false
  for (const message of messages) {
    const record = typeof message === 'object' && message !== null ? message as Record<string, unknown> : undefined
    if (record?.role === 'compactionSummary') compacted = true
    let childUpdates: AgentEvent[] = []
    if (record?.role === 'toolResult' && typeof record.toolCallId === 'string' && record.toolCallId) {
      // Compaction can leave only a SendMessage reference, never a second launch.
      const launch = record.toolName === 'Agent'
      const reference = record.toolName === 'SendMessage' && !record.isError
      const agentId = (launch || reference) && subagentDetailsFromResult(record)?.agentId
      const runId = record.toolName === 'Workflow' && workflowDetailsFromResult(record)?.runId
      if (agentId && !replayed.has(agentId)) {
        replayed.add(agentId)
        childUpdates = session.replaySubagent(launch ? record.toolCallId : undefined, record, !!emit)
      } else if (runId && !replayed.has(runId)) {
        replayed.add(runId)
        childUpdates = session.replayWorkflow(record.toolCallId, record, !!emit)
      }
    }
    if (!emit) continue
    for (const update of childUpdates) if (update.type === 'subagent') children.add(update.sessionId)
    // Declare the child before emitting a tool update referencing it.
    const first = childUpdates[0]
    const declareFirst = first?.type === 'subagent' && record?.toolName !== 'Workflow'
    if (declareFirst) await emit(first)
    for (const update of session.replayMessage(message)) await emit(update)
    for (let i = declareFirst ? 1 : 0; i < childUpdates.length; i++) await emit(childUpdates[i]!)
  }
  // Even the last SendMessage can be summarized. Never replay unreferenced history.
  if (compacted) session.restoreSavedSubagents()
  return children
}

export class PiAcpAgent {
  private readonly conn: AcpClient
  /** Also used to register in-memory sessions in core tests. */
  readonly sessions = new SessionManager()
  private readonly store = new SessionStore()
  private clientCapabilities: ClientCapabilities = {}
  private readonly restoringSessions = new Map<string, Promise<PiAcpSession>>()
  private readonly idempotencyKeys = new Map<string, Map<string, Promise<PromptResult>>>()
  private readonly respawnGuard = new RespawnGuard()

  dispose(): void {
    this.sessions.disposeAll()
  }

  /** Resolves a known child subagent session owned by any active root session. */
  private findKnownSubagent(sessionId: string): { parent: PiAcpSession; info: SubagentInfo } | null {
    if (typeof this.sessions.values !== 'function') return null
    for (const session of this.sessions.values()) {
      const info = session.getSubagentInfo?.(sessionId)
      if (info) return { parent: session, info }
    }
    return null
  }

  /** Returns the owning root sessionId for a known child subagent, or the original id otherwise. */
  rootSessionIdFor(sessionId: string): string {
    return this.findKnownSubagent(sessionId)?.parent.sessionId ?? sessionId
  }

  private rejectIfKnownSubagent(sessionId: string, method: string): void {
    if (!this.findKnownSubagent(sessionId)) return
    throw AgentError.invalidParams(
      { sessionId, reason: 'subagent_read_only', method },
      `Subagent session ${sessionId} does not support ${method}`
    )
  }

  // Remember recent session cwd and use it as the default filter.
  private lastSessionCwd: string | null = null

  constructor(conn: AcpClient, _config?: unknown) {
    this.conn = conn
    void _config
  }

  private cleanupFailedNewSession(sessionId: string, state?: unknown): void {
    this.sessions.close(sessionId)

    const stateSessionFile = piStateSessionFile(state)
    const sessionFile =
      stateSessionFile && stateSessionFile.trim() ? stateSessionFile : this.store.get(sessionId)?.sessionFile

    if (typeof sessionFile === 'string' && sessionFile.trim()) {
      try {
        if (existsSync(sessionFile)) unlinkSync(sessionFile)
      } catch {
        // ignore cleanup failures; the auth/internal error is the primary result
      }
    }

    this.store.delete(sessionId)
  }

  private findStoredSession(sessionId: string): { cwd: string; sessionFile: string } | null {
    if (!isValidSessionId(sessionId)) throw AgentError.invalidParams('Invalid sessionId')
    const stored = this.store.get(sessionId)
    if (stored?.cwd && stored?.sessionFile) {
      if (isNestedPiSessionFile(stored.sessionFile) || hasLinkedSessionPath(stored.sessionFile)) {
        throw new AgentError(-32002, 'Session not found')
      }
      return { cwd: stored.cwd, sessionFile: stored.sessionFile }
    }

    const piSession = findPiSession(sessionId)
    if (!piSession) return null

    this.store.upsert({
      sessionId,
      cwd: piSession.cwd,
      sessionFile: piSession.sessionFile
    })

    return {
      cwd: piSession.cwd,
      sessionFile: piSession.sessionFile
    }
  }

  private async restoreSession(
    sessionId: string,
    opts?: { cwd?: string; mcpServers?: McpServer[] }
  ): Promise<PiAcpSession> {
    if (!isValidSessionId(sessionId)) throw AgentError.invalidParams('Invalid sessionId')
    const existing = this.sessions.maybeGet(sessionId)
    if (existing) return existing

    const inFlight = this.restoringSessions.get(sessionId)
    if (inFlight) return inFlight

    const restorePromise = (async () => {
      const stored = this.findStoredSession(sessionId)
      if (!stored) {
        throw AgentError.invalidParams(`Unknown sessionId: ${sessionId}`)
      }

      const cwd = opts?.cwd ?? stored.cwd

      this.respawnGuard.tryAcquire(sessionId)

      const mcpInjection = opts?.mcpServers?.length ? prepareMcpInjection(opts.mcpServers) : null
      let proc: PiRpcProcess
      try {
        proc = await PiRpcProcess.spawn({
          cwd,
          sessionPath: stored.sessionFile,
          piCommand: process.env.PI_ACP_PI_COMMAND,
          ...(mcpInjection ? { mcpInjection } : {})
        })
      } catch (e: any) {
        mcpInjection?.cleanup()
        if (e?.name === 'PiRpcSpawnError') {
          throw AgentError.internalError({ code: e?.code }, String(e?.message ?? e))
        }
        throw e
      }

      const fileCommands = loadSlashCommands(cwd)
      const session = this.sessions.getOrCreate(sessionId, {
        cwd,
        mcpServers: opts?.mcpServers ?? [],
        conn: this.conn,
        proc,
        fileCommands,
        mcpInjection,
        clientCapabilities: this.clientCapabilities,
        sessionFile: stored.sessionFile
      })
      if (mcpInjection?.degraded) session.emitMcpInjectionDegraded()

      try {
        this.lastSessionCwd = cwd
        this.store.upsert({ sessionId, cwd, sessionFile: stored.sessionFile })

        // Direct prompt/config requests can respawn Pi without a load or resume pass.
        if (!opts) session.restoreSavedSubagents()
        const title = readPiSessionTitle(stored.sessionFile)
        if (title) await session.publishTitle(title, null)

        return session
      } catch (err) {
        this.sessions.close(sessionId)
        throw err
      }
    })()

    this.restoringSessions.set(sessionId, restorePromise)

    try {
      return await restorePromise
    } finally {
      this.restoringSessions.delete(sessionId)
    }
  }

  async initialize(clientCapabilities: ClientCapabilities = {}): Promise<AgentInfo> {
    this.clientCapabilities = clientCapabilities
    return {
      name: 'tachikoma-acp',
      title: 'Tachikoma ACP adapter',
      version: '0.1.0'
    }
  }

  async newSession(params: NewSessionParams) {
    checkInitialConfig(params)
    if (!isAbsolute(params.cwd)) {
      throw AgentError.invalidParams(`cwd must be an absolute path: ${params.cwd}`)
    }
    warnAdditionalDirectories('session/new', params.additionalDirectories)

    this.lastSessionCwd = params.cwd

    const fileCommands = loadSlashCommands(params.cwd)
    const enableSkillCommands = getEnableSkillCommands(params.cwd)

    // Pi doesn't support mcpServers, but we accept and store.
    const session = await this.sessions.create({
      cwd: params.cwd,
      mcpServers: params.mcpServers ?? [],
      conn: this.conn,
      fileCommands,
      piCommand: process.env.PI_ACP_PI_COMMAND,
      clientCapabilities: this.clientCapabilities
    })

    // Fetch state + models once (parallel) to reduce startup latency.
    let state: unknown = null
    let availableModels: unknown = null
    let stateErr: unknown = null
    let availableModelsErr: unknown = null

    await Promise.all([
      session.proc
        .getState()
        .then(s => {
          state = s
        })
        .catch(err => {
          stateErr = err
          state = null
        }),
      session.proc
        .getAvailableModels()
        .then(m => {
          availableModels = m
        })
        .catch(err => {
          availableModelsErr = err
          availableModels = null
        })
    ])

    const availableModelsAuthErr = maybeAuthRequiredError(availableModelsErr, this.clientCapabilities)

    if (availableModelsAuthErr) {
      this.cleanupFailedNewSession(session.sessionId, state)
      throw availableModelsAuthErr
    }

    if (availableModelsErr) {
      this.cleanupFailedNewSession(session.sessionId, state)
      throw AgentError.internalError({}, String((availableModelsErr as Error)?.message ?? availableModelsErr))
    }

    // If pi has no models available after spawning, it's effectively unauthenticated.
    const rawModelsCount = piModelsList(availableModels).length

    if (rawModelsCount === 0) {
      this.cleanupFailedNewSession(session.sessionId, state)
      throw AgentError.authRequired(
        {
          authMethods: getAuthMethods({
            supportsTerminalAuthMeta: this.clientCapabilities._meta?.['terminal-auth'] === true
          })
        },
        'Configure an API key or log in with an OAuth provider.'
      )
    }

    if (stateErr && maybeAuthRequiredError(stateErr, this.clientCapabilities)) {
      this.cleanupFailedNewSession(session.sessionId, state)
      throw AgentError.authRequired(
        {
          authMethods: getAuthMethods({
            supportsTerminalAuthMeta: this.clientCapabilities._meta?.['terminal-auth'] === true
          })
        },
        'Configure an API key or log in with an OAuth provider.'
      )
    }

    let configuration: Awaited<ReturnType<typeof getSessionConfiguration>>
    try {
      if (stateErr) throw stateErr
      await applyInitialConfigOptions(session.proc, params.configOptions)
      configuration = params.configOptions?.length
        ? await getSessionConfiguration(session.proc)
        : await getSessionConfiguration(session.proc, { state, availableModels })
    } catch (err) {
      this.cleanupFailedNewSession(session.sessionId, state)
      throw (
        maybeAuthRequiredError(err, this.clientCapabilities) ??
        AgentError.internalError({}, String((err as Error)?.message ?? err))
      )
    }
    const { configOptions, models, modes } = configuration
    if (models) recordExactThinking(params.cwd, models.currentModelId, modes.availableModes.map(mode => mode.id))

    const quietStartup = getQuietStartup(params.cwd)
    const updateNotice = await buildUpdateNotice()

    // If quietStartup is enabled, suppress the full "startup info" prelude, but still surface
    // the "New version available" notice (if any) since it's high-signal and actionable.
    let preludeText = quietStartup
      ? updateNotice
        ? updateNotice + '\n'
        : ''
      : await buildStartupInfo({
          cwd: params.cwd,
          fileCommands,
          updateNotice
        })

    const mcpSection = buildMcpStartupSection(session.mcpInjection)
    if (mcpSection) preludeText = preludeText ? `${preludeText}${mcpSection}` : mcpSection

    if (preludeText) session.setStartupInfo(preludeText)

    const response = {
      sessionId: session.sessionId,
      configOptions,
      models,
      modes,
      _meta: {
        piAcp: {
          startupInfo: preludeText || null
        }
      }
    }

    // Try to send it immediately after session/new returns; if the client ignores it,
    // it will still be emitted as the first chunk of the first prompt.
    if (preludeText) setTimeout(() => session.sendStartupInfoIfPending(), 0)

    // Advertise slash commands (ACP: available_commands_update)
    // Important: some clients (e.g. Zed) will ignore notifications for an unknown sessionId.
    // So we must send this *after* the session/new response has been delivered.
    this.advertiseCommandsAfter(session, { enableSkillCommands, fileCommands })

    return response
  }

  async prompt(params: PromptParams, signal?: AbortSignal): Promise<PromptResult> {
    this.rejectIfKnownSubagent(params.sessionId, 'session/prompt')
    const key = params.idempotencyKey
    if (key != null && (typeof key !== 'string' || key.length < 1 || key.length > 255)) {
      throw AgentError.invalidParams('idempotencyKey must be a string of 1 to 255 characters')
    }
    if (key == null) return this.performPrompt(params, signal)

    const keys = this.idempotencyKeys.get(params.sessionId) ?? new Map<string, Promise<PromptResult>>()
    const previous = keys.get(key)
    if (previous) return previous

    const request = this.performPrompt(params, signal)
    keys.set(key, request)
    this.idempotencyKeys.set(params.sessionId, keys)
    try {
      return await request
    } catch (error) {
      if (keys.get(key) === request) keys.delete(key)
      throw error
    }
  }

  private async performPrompt(params: PromptParams, signal?: AbortSignal): Promise<PromptResult> {
    if (signal?.aborted) throw new AgentError(-32800, 'Request cancelled', signal.reason)

    let started = false
    let response: PromptResponse | undefined
    try {
      const session = await this.restoreSession(params.sessionId)
      await session.waitForReplay?.()
      if (signal?.aborted) throw new AgentError(-32800, 'Request cancelled', signal.reason)
      await this.conn.sessionUpdate({
        sessionId: params.sessionId,
        update: { type: 'turn_state', state: 'running', ...backgroundSnapshot(session) }
      })
      started = true
      if (signal?.aborted) throw new AgentError(-32800, 'Request cancelled', signal.reason)
      const turn: PromptTurn = { prompt: params.prompt }
      // Built-ins and prompts handled without a Pi user message have no history ID.
      const echoLocalPrompt = async () => {
        const messageId = `pi-acp:user:${randomUUID()}`
        await this.conn.sessionUpdate({
          sessionId: params.sessionId,
          update: { type: 'user_message', messageId, content: turn.prompt }
        })
        return messageId
      }
      response = await this.runPrompt(session, turn, echoLocalPrompt)
      return { userMessageId: turn.userMessageId ?? await echoLocalPrompt(), ...response }
    } catch (error) {
      if (signal?.aborted && !(error instanceof AgentError && error.code === -32800)) {
        throw new AgentError(-32800, 'Request cancelled', signal.reason)
      }
      throw error
    } finally {
      if (started) {
        // A failed notification must not replace the original prompt error.
        await this.conn.sessionUpdate({
          sessionId: params.sessionId,
          update: { type: 'turn_state', state: 'idle', ...response, ...backgroundSnapshot(this.sessions.maybeGet(params.sessionId)) }
        }).catch(err => { if (response) throw err })
      }
    }
  }

  private async runPrompt(session: PiAcpSession, turn: PromptTurn, echoLocalPrompt: () => Promise<string>): Promise<PromptResponse> {
    const { message, images } = promptToPiMessage(turn.prompt)

    // Built-in ACP slash command handling (headless-friendly subset).
    // Note: file-based slash commands are expanded inside session.prompt().
    if (images.length === 0 && message.trimStart().startsWith('/')) {
      const trimmed = message.trim()
      const space = trimmed.indexOf(' ')
      const cmd = space === -1 ? trimmed.slice(1) : trimmed.slice(1, space)
      const argsString = space === -1 ? '' : trimmed.slice(space + 1)
      const args = parseCommandArgs(argsString)

      const builtin = await runBuiltinCommand(cmd, {
        session,
        conn: this.conn,
        args,
        clientCapabilities: this.clientCapabilities
      }, async () => { turn.userMessageId = await echoLocalPrompt() })
      if (builtin) return builtin
    }

    // Once inserted, an ACP prompt cannot be withdrawn by request cancellation.
    const result = await session.prompt(message, images, promptToSessionTitle(turn.prompt) ?? undefined, undefined, turn)

    // ACP v1 reports failures as request errors, not successful end_turn responses.
    if (result === 'error' && !session.wasCancelRequested()) {
      throw AgentError.internalError({}, 'Pi prompt failed')
    }
    const stopReason: EventStopReason = result === 'error' ? 'cancelled' : result

    return { stopReason, ...(turn.usage ? { usage: turn.usage } : {}) }
  }

  async cancel(params: SessionIdParams): Promise<void> {
    const session = this.sessions.maybeGet(params.sessionId)
    if (session) {
      await session.cancel()
      return
    }
    const subagent = this.findKnownSubagent(params.sessionId)
    if (subagent?.info.canCancel) {
      await subagent.parent.cancelSubagent(params.sessionId)
    }
  }

  async listSessions(params: ListSessionsParams = {}): Promise<{
    sessions: SessionInfo[]
    nextCursor: string | null
    _meta: Record<string, unknown>
  }> {
    // ACP: filter by cwd if provided.
    // Zed currently sends `{}` (no cwd), so we default to the last session cwd to
    // emulate pi's `/resume` picker (project-scoped).
    const all = listPiSessions()

    const effectiveCwd = params.cwd ?? this.lastSessionCwd
    const filtered = effectiveCwd ? all.filter(s => s.cwd === effectiveCwd) : all

    // Cursor-based pagination (opaque cursor). For MVP, we use a simple numeric offset.
    // If cursor is invalid, treat as 0.
    const offset = params.cursor ? Number.parseInt(params.cursor, 10) : 0
    const start = Number.isFinite(offset) && offset > 0 ? offset : 0

    const PAGE_SIZE = 50
    const page = filtered.slice(start, start + PAGE_SIZE)

    const sessions: SessionInfo[] = page.map(s => ({
      sessionId: s.sessionId,
      cwd: s.cwd,
      title: s.title,
      updatedAt: s.updatedAt
    }))

    const nextCursor = start + PAGE_SIZE < filtered.length ? String(start + PAGE_SIZE) : null

    return { sessions, nextCursor, _meta: {} }
  }

  async loadSession(params: LoadSessionParams) {
    checkInitialConfig(params)
    if (!isAbsolute(params.cwd)) {
      throw AgentError.invalidParams(`cwd must be an absolute path: ${params.cwd}`)
    }
    this.rejectIfKnownSubagent(params.sessionId, 'session/load')
    warnAdditionalDirectories('session/load', params.additionalDirectories)

    // If the client is re-loading a session that is already active, tear down the existing
    // pi subprocess so we can start fresh and re-advertise commands reliably.
    // (Some clients may call session/load when restoring from history.)
    this.sessions.close(params.sessionId)

    this.lastSessionCwd = params.cwd

    const stored = this.findStoredSession(params.sessionId)
    if (!stored) {
      throw AgentError.invalidParams(`Unknown sessionId: ${params.sessionId}`)
    }

    const enableSkillCommands = getEnableSkillCommands(params.cwd)
    const session = await this.restoreSession(params.sessionId, {
      cwd: params.cwd,
      mcpServers: params.mcpServers
    })
    const proc = session.proc
    let configuration: Awaited<ReturnType<typeof getSessionConfiguration>>
    try {
      configuration = await getSessionConfiguration(proc)
    } catch (err) {
      this.sessions.close(session.sessionId)
      throw err
    }
    const { configOptions, models, modes } = configuration
    if (models) recordExactThinking(params.cwd, models.currentModelId, modes.availableModes.map(mode => mode.id))
    const fileCommands = loadSlashCommands(params.cwd)

    // (Optional) ensure mapping stays fresh.
    this.store.upsert({
      sessionId: params.sessionId,
      cwd: params.cwd,
      sessionFile: stored.sessionFile
    })

    // Replay full conversation history.
    const data = await proc.getMessages()
    const messages = piMessagesList(data)
    await restoreMessagesWithSubagents(session, messages, update => this.conn.sessionUpdate({ sessionId: session.sessionId, update }))

    const response = {
      configOptions,
      models,
      modes,
      _meta: {
        piAcp: {
          startupInfo: null
        }
      }
    }

    // Advertise slash commands after the response so the client knows the session exists.
    this.advertiseCommandsAfter(session, { enableSkillCommands, fileCommands })

    return response
  }

  /** Advertise slash commands after a response so the client knows the session
   * exists (clients ignore notifications for unknown session ids), preferring
   * pi's live command list over file-based prompt templates. */
  private advertiseCommandsAfter(
    session: PiAcpSession,
    opts: { enableSkillCommands: boolean; fileCommands: FileSlashCommand[] }
  ): void {
    setTimeout(() => {
      void (async () => {
        // Publish real context usage now that the client knows the sessionId, so
        // the window size is correct before the first prompt.
        await session.publishContextUsage()

        try {
          const pi = await session.proc.getCommands()
          const { commands } = toAvailableCommandsFromPiGetCommands(pi, {
            enableSkillCommands: opts.enableSkillCommands,
            includeExtensionCommands: true
          })

          await this.conn.sessionUpdate({
            sessionId: session.sessionId,
            update: {
              type: 'available_commands_update',
              availableCommands: mergeCommands(commands, builtinAvailableCommands())
            }
          })
          return
        } catch {
          // Fall back to file-based prompt templates (legacy behavior).
        }

        await this.conn.sessionUpdate({
          sessionId: session.sessionId,
          update: {
            type: 'available_commands_update',
            availableCommands: mergeCommands(toAvailableCommands(opts.fileCommands), builtinAvailableCommands())
          }
        })
      })()
    }, 0)
  }

  async forkSession(params: ForkSessionParams) {
    checkInitialConfig(params)
    if (!isAbsolute(params.cwd)) {
      throw AgentError.invalidParams(`cwd must be an absolute path: ${params.cwd}`)
    }
    this.rejectIfKnownSubagent(params.sessionId, 'session/fork')
    warnAdditionalDirectories('session/fork', params.additionalDirectories)

    const stored = this.findStoredSession(params.sessionId)
    if (!stored) {
      throw AgentError.invalidParams(`Unknown sessionId: ${params.sessionId}`)
    }

    const mcpInjection = params.mcpServers?.length ? prepareMcpInjection(params.mcpServers) : null
    let proc: PiRpcProcess
    try {
      proc = await PiRpcProcess.spawn({
        cwd: params.cwd,
        forkSessionPath: stored.sessionFile,
        piCommand: process.env.PI_ACP_PI_COMMAND,
        ...(mcpInjection ? { mcpInjection } : {})
      })
    } catch (e: any) {
      mcpInjection?.cleanup()
      if (e?.name === 'PiRpcSpawnError') {
        throw AgentError.internalError({ code: e?.code }, String(e?.message ?? e))
      }
      throw e
    }

    let state: unknown = null
    try {
      state = await proc.getState()
    } catch {
      state = null
    }
    const sessionId = piStateSessionId(state) ?? crypto.randomUUID()
    const sessionFile = piStateSessionFile(state)

    const fileCommands = loadSlashCommands(params.cwd)
    // Registers the forked session so subsequent requests address it directly.
    const session = this.sessions.getOrCreate(sessionId, {
      cwd: params.cwd,
      mcpServers: params.mcpServers ?? [],
      conn: this.conn,
      proc,
      fileCommands,
      mcpInjection,
      clientCapabilities: this.clientCapabilities,
      sessionFile
    })
    if (mcpInjection?.degraded) session.emitMcpInjectionDegraded()

    try {
      this.lastSessionCwd = params.cwd
      if (sessionFile) this.store.upsert({ sessionId, cwd: params.cwd, sessionFile })
      await applyInitialConfigOptions(proc, params.configOptions)
      const { configOptions, modes, models } = await getSessionConfiguration(proc)
      if (models) recordExactThinking(params.cwd, models.currentModelId, modes.availableModes.map(mode => mode.id))
      return { sessionId, modes, configOptions }
    } catch (err) {
      this.sessions.close(sessionId)
      throw err
    }
  }

  async resumeSession(params: ResumeSessionParams) {
    checkInitialConfig(params)
    if (params.replayFrom != null && (typeof params.replayFrom !== 'object' || params.replayFrom.type !== 'start')) {
      throw AgentError.invalidParams('Unsupported replay cursor')
    }
    if (!isAbsolute(params.cwd)) {
      throw AgentError.invalidParams(`cwd must be an absolute path: ${params.cwd}`)
    }
    this.rejectIfKnownSubagent(params.sessionId, 'session/resume')

    const existing = this.sessions.maybeGet(params.sessionId)
    const session = await this.restoreSession(params.sessionId, {
      cwd: params.cwd,
      mcpServers: params.mcpServers ?? []
    })
    // A live process cannot change its workspace or injected MCP descriptors.
    if (session.cwd !== params.cwd || !isDeepStrictEqual(session.mcpServers, params.mcpServers ?? [])) {
      throw AgentError.invalidParams('Close the session before resuming with a different cwd or MCP servers')
    }

    try {
      await applyInitialConfigOptions(session.proc, params.configOptions)
      const { configOptions, modes, models } = await getSessionConfiguration(session.proc)
      if (models) recordExactThinking(params.cwd, models.currentModelId, modes.availableModes.map(mode => mode.id))
      if (params.replayFrom?.type === 'start') {
        session.beginReplay()
        try {
          const messages = piMessagesList(await session.proc.getMessages())
          const emit = (update: AgentEvent) => this.conn.sessionUpdate({ sessionId: session.sessionId, update })
          const children = await restoreMessagesWithSubagents(session, messages, emit)
          for (const targetSessionId of children) await emit({ type: 'replay_complete', targetSessionId })
          await emit({ type: 'replay_complete' })
        } finally {
          await session.endReplay()
        }
      } else if (!existing) {
        await restoreMessagesWithSubagents(session, piMessagesList(await session.proc.getMessages()))
      }
      // Replayed capabilities and state are historical, not a current background declaration.
      for (const update of session.backgroundDeclarations()) {
        await this.conn.sessionUpdate({ sessionId: session.sessionId, update })
      }
      await this.conn.sessionUpdate({
        sessionId: session.sessionId,
        update: { type: 'turn_state', state: session.isTurnActive() ? 'running' : 'idle', ...backgroundSnapshot(session) }
      })
      this.lastSessionCwd = session.cwd
      return { configOptions, modes }
    } catch (err) {
      if (!existing) this.sessions.close(session.sessionId)
      throw err
    }
  }

  async sessionOptions(params: { cwd: string; sessionId?: string | null }, signal?: AbortSignal): Promise<{ configOptions: ConfigOption[] }> {
    if (!isAbsolute(params.cwd)) throw AgentError.invalidParams(`cwd must be an absolute path: ${params.cwd}`)
    if (signal?.aborted) throw new AgentError(-32800, 'Request cancelled', signal.reason)
    if (params.sessionId != null && !isValidSessionId(params.sessionId)) throw AgentError.invalidParams('Invalid sessionId')
    let selection: { provider?: string; model?: string; thinkingLevel?: string }
    if (params.sessionId) {
      const active = this.sessions.maybeGet(params.sessionId)
      if (active) {
        if (active.cwd !== params.cwd) throw AgentError.invalidParams('cwd does not match session')
        return { configOptions: (await getSessionConfiguration(active.proc)).configOptions }
      }
      const subagent = this.findKnownSubagent(params.sessionId)
      if (subagent) {
        const effectiveCwd = subagent.info.cwd || subagent.parent.cwd
        if (effectiveCwd !== params.cwd) throw AgentError.invalidParams('cwd does not match session')
        const fromFile = subagent.info.sessionFile && existsSync(subagent.info.sessionFile)
          ? readPiSessionConfigSelection(subagent.info.sessionFile)
          : {}
        selection = {
          model: subagent.info.model ?? fromFile.model,
          thinkingLevel: subagent.info.thinkingLevel ?? fromFile.thinkingLevel
        }
      } else {
        const stored = this.findStoredSession(params.sessionId)
        if (!stored || !existsSync(stored.sessionFile)) throw new AgentError(-32002, 'Session not found', { sessionId: params.sessionId })
        if (stored.cwd !== params.cwd) throw AgentError.invalidParams('cwd does not match session')
        selection = readPiSessionConfigSelection(stored.sessionFile)
      }
    } else {
      selection = getDefaultModelSettings(params.cwd)
    }
    const selectedModel = selection.provider && selection.model ? `${selection.provider}/${selection.model}` : selection.model
    const options = await getModelCatalog(params.cwd, selectedModel)
    const configOptions = options.map(option => {
      if (option.configId === MODEL_CONFIG_ID) {
        if (selectedModel && !option.options.some(item => item.value === selectedModel)) {
          return { ...option, currentValue: selectedModel, options: [...option.options, { value: selectedModel, name: selectedModel }] }
        }
        return { ...option, ...(selectedModel ? { currentValue: selectedModel } : {}) }
      }
      if (option.configId === THOUGHT_LEVEL_CONFIG_ID) {
        return { ...option, currentValue: selection.thinkingLevel && option.options.some(item => item.value === selection.thinkingLevel)
          ? selection.thinkingLevel : option.currentValue }
      }
      return option
    })
    if (signal?.aborted) throw new AgentError(-32800, 'Request cancelled', signal.reason)
    return { configOptions }
  }

  async sessionStatus(params: SessionIdParams): Promise<{ status: 'open' | 'saved'; state?: SubagentStateSnapshot }> {
    if (!isValidSessionId(params.sessionId)) throw AgentError.invalidParams('Invalid sessionId')
    const active = this.sessions.maybeGet(params.sessionId)
    if (active) return { status: 'open', state: { state: active.isTurnActive() ? 'running' : 'idle', ...backgroundSnapshot(active) } }
    const subagent = this.findKnownSubagent(params.sessionId)
    if (subagent) return { status: subagent.info.live ? 'open' : 'saved', state: subagent.info.state }
    const stored = this.findStoredSession(params.sessionId)
    if (!stored || !existsSync(stored.sessionFile)) throw new AgentError(-32002, 'Session not found', { sessionId: params.sessionId })
    return { status: 'saved' }
  }

  async setSessionTitle(params: SessionIdParams & { title: string }): Promise<{ title: string }> {
    if (!isValidSessionId(params.sessionId)) throw AgentError.invalidParams('Invalid sessionId')
    this.rejectIfKnownSubagent(params.sessionId, 'session/set_title')
    const title = typeof params.title === 'string' ? params.title.replace(/[\r\n]+/g, ' ').trim() : ''
    if (!title) throw AgentError.invalidParams('title must not be empty')
    const active = this.sessions.maybeGet(params.sessionId)
    if (active) {
      await active.setSessionName(title)
    } else {
      const stored = this.findStoredSession(params.sessionId)
      if (!stored || !existsSync(stored.sessionFile)) throw new AgentError(-32002, 'Session not found', { sessionId: params.sessionId })
      appendPiSessionTitle(stored.sessionFile, title)
    }
    return { title }
  }

  async closeSession(params: SessionIdParams): Promise<Record<string, never>> {
    this.rejectIfKnownSubagent(params.sessionId, 'session/close')
    // A restore already in progress must finish before its process can be reclaimed.
    await this.restoringSessions.get(params.sessionId)?.catch(() => {})
    this.sessions.close(params.sessionId)
    return {}
  }

  async deleteSession(params: SessionIdParams): Promise<Record<string, never>> {
    if (!isValidSessionId(params.sessionId)) throw AgentError.invalidParams('Invalid sessionId')
    this.rejectIfKnownSubagent(params.sessionId, 'session/delete')
    await this.restoringSessions.get(params.sessionId)?.catch(() => {})
    const stored = this.store.get(params.sessionId)
    const sessionFile = stored?.sessionFile ?? findPiSession(params.sessionId)?.sessionFile
    if (sessionFile ? isNestedPiSessionFile(sessionFile) : findNestedPiSessionFile(params.sessionId)) {
      throw new AgentError(-32002, 'Session not found')
    }
    await this.closeSession(params)

    // Unknown IDs remain idempotent, but hidden child IDs must never be deleted directly.
    if (!stored && !sessionFile) return {}
    if (sessionFile) {
      try {
        deletePiSessionFiles(sessionFile, params.sessionId)
      } catch (err) {
        throw AgentError.internalError({}, `Failed to delete session: ${String(err)}`)
      }
    }
    this.store.delete(params.sessionId)
    return {}
  }

  async setSessionMode(params: SetSessionModeParams): Promise<Record<string, never>> {
    this.rejectIfKnownSubagent(params.sessionId, 'session/set_mode')
    const session = await this.restoreSession(params.sessionId)

    const mode = params.modeId
    if (typeof mode !== 'string' || mode.length === 0) {
      throw AgentError.invalidParams('Expected nonempty string modeId')
    }

    await session.proc.setThinkingLevel(mode)

    await emitConfigOptionsUpdate(this.conn, session.sessionId, session.proc)

    return {}
  }

  async setSessionConfigOption(params: SetSessionConfigOptionParams): Promise<{ configOptions: ConfigOption[] }> {
    this.rejectIfKnownSubagent(params.sessionId, 'session/set_config_option')
    const session = await this.restoreSession(params.sessionId)
    const configId = String(params.configId)
    let modelChanged = false

    if (typeof params.value !== 'string') {
      throw AgentError.invalidParams(`Expected string value for config option: ${configId}`)
    }
    const available = (await getSessionConfiguration(session.proc)).configOptions.find(option => option.configId === configId)
    if (!available || !available.options.some(option => option.value === params.value)) {
      throw AgentError.invalidParams(`Invalid value for config option: ${configId}`)
    }

    if (configId === MODEL_CONFIG_ID) {
      await setSessionModel(session.proc, params.value)
      modelChanged = true
    } else if (configId === THOUGHT_LEVEL_CONFIG_ID) {
      if (params.value.length === 0) {
        throw AgentError.invalidParams('Expected nonempty thinking level')
      }

      await session.proc.setThinkingLevel(params.value)
    } else {
      throw AgentError.invalidParams(`Unknown config option: ${configId}`)
    }

    const configOptions = await emitConfigOptionsUpdate(this.conn, session.sessionId, session.proc)
    // A different model can mean a different context window; refresh it immediately.
    if (modelChanged) await session.publishContextUsage()
    return { configOptions }
  }
}
