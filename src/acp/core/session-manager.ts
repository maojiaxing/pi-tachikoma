import { AgentError, type AcpClient, type BindMcp, type ClientCapabilities, type McpServer } from './contracts.ts'
import { PiRpcProcess, PiRpcSpawnError } from '../../pi-rpc/process.ts'
import { piStateSessionFile, piStateSessionId } from '../../pi-rpc/views.ts'
import { prepareSessionMcp, type McpInjectionPlanner } from './mcp-descriptor.ts'
import { SessionStore } from './session-store.ts'
import { PiAcpSession } from './session.ts'
import type { FileSlashCommand } from './slash-commands.ts'

export type SessionCreateParams = {
  cwd: string
  mcpServers: McpServer[]
  bindMcp?: BindMcp
  conn: AcpClient
  fileCommands?: FileSlashCommand[]
  piCommand?: string
  clientCapabilities?: ClientCapabilities
}

/** Acquire a binding only for a new Pi process, never for an active resume. */
export async function spawnSessionProcess(
  params: Omit<Parameters<typeof PiRpcProcess.spawn>[0], 'mcpInjection'>,
  setup?: { mcpServers?: McpServer[]; bindMcp?: BindMcp }
) {
  const mcpInjection = setup?.mcpServers?.length ? await prepareSessionMcp(setup.mcpServers, setup.bindMcp) : null
  try {
    const proc = await PiRpcProcess.spawn({ ...params, ...(mcpInjection ? { mcpInjection } : {}) })
    return { proc, mcpInjection }
  } catch (error) {
    mcpInjection?.cleanup()
    if (error instanceof PiRpcSpawnError) throw AgentError.internalError({ code: error.code }, error.message)
    throw error
  }
}

export class SessionManager {
  private sessions = new Map<string, PiAcpSession>()
  private readonly store = new SessionStore()

  /** Active non-disposed sessions. */
  values(): PiAcpSession[] {
    const out: PiAcpSession[] = []
    for (const id of [...this.sessions.keys()]) {
      const session = this.maybeGet(id)
      if (session) out.push(session)
    }
    return out
  }

  /** Dispose all sessions and their underlying pi subprocesses. */
  disposeAll(): void {
    for (const [id] of this.sessions) this.close(id)
  }

  /** Get a registered session if it exists (no throw). */
  maybeGet(sessionId: string): PiAcpSession | undefined {
    const session = this.sessions.get(sessionId)
    if (session?.isDisposed()) {
      this.close(sessionId)
      return undefined
    }
    return session
  }

  /**
   * Dispose a session's underlying pi process and remove it from the manager.
   * Used when clients explicitly reload a session and we want a fresh pi subprocess.
   */
  close(sessionId: string): void {
    const s = this.sessions.get(sessionId)
    if (!s) return
    try {
      s.dispose()
    } catch {
      // ignore
    }
    this.sessions.delete(sessionId)
  }

  async create(params: SessionCreateParams): Promise<PiAcpSession> {
    // Let pi manage session persistence in its default location (~/.pi/agent/sessions/...)
    // so sessions are visible to the regular `pi` CLI.
    const runtime = await spawnSessionProcess({ cwd: params.cwd, piCommand: params.piCommand }, params)
    const state = await runtime.proc.getState().catch(() => null)
    const sessionId = piStateSessionId(state) ?? crypto.randomUUID()
    return this.getOrCreate(sessionId, { ...params, ...runtime, sessionFile: piStateSessionFile(state) }, true)
  }

  get(sessionId: string): PiAcpSession {
    const s = this.maybeGet(sessionId)
    if (!s) throw AgentError.invalidParams(`Unknown sessionId: ${sessionId}`)
    return s
  }

  getOrCreate(
    sessionId: string,
    params: SessionCreateParams & { proc: PiRpcProcess; mcpInjection?: McpInjectionPlanner | null; sessionFile?: string | null },
    isNew = false
  ): PiAcpSession {
    const existing = this.maybeGet(sessionId)
    if (existing?.proc === params.proc) return existing
    try {
      // A second process must never replace a live session or inherit its authorization.
      if (existing) throw AgentError.internalError('Pi returned an already active sessionId')
      params.conn.signal.throwIfAborted()
      if (!params.mcpInjection?.degraded) params.mcpInjection?.signal?.throwIfAborted()
      if (isNew && params.sessionFile) this.store.upsert({ sessionId, cwd: params.cwd, sessionFile: params.sessionFile })
      const session = new PiAcpSession({ ...params, sessionId, autoTitle: isNew })
      this.sessions.set(sessionId, session)
      if (params.mcpInjection?.degraded) session.emitMcpInjectionDegraded()
      return session
    } catch (error) {
      params.mcpInjection?.cleanup()
      params.proc.dispose()
      throw error
    }
  }
}
