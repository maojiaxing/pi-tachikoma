import { AgentError, type AcpClient, type ClientCapabilities, type McpServer } from './contracts.ts'
import { PiRpcProcess, PiRpcSpawnError } from '../../pi-rpc/process.ts'
import { prepareMcpInjection, type McpInjectionPlanner } from './mcp-descriptor.ts'
import { SessionStore } from './session-store.ts'
import { PiAcpSession } from './session.ts'
import type { FileSlashCommand } from './slash-commands.ts'

export type SessionCreateParams = {
  cwd: string
  mcpServers: McpServer[]
  conn: AcpClient
  fileCommands?: FileSlashCommand[]
  piCommand?: string
  clientCapabilities?: ClientCapabilities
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
    const mcpInjection = params.mcpServers.length ? prepareMcpInjection(params.mcpServers) : null
    let proc: PiRpcProcess
    try {
      proc = await PiRpcProcess.spawn({
        cwd: params.cwd,
        piCommand: params.piCommand,
        ...(mcpInjection ? { mcpInjection } : {})
      })
    } catch (e) {
      mcpInjection?.cleanup()
      if (e instanceof PiRpcSpawnError) {
        throw AgentError.internalError({ code: e.code }, e.message)
      }
      throw e
    }

    try {
      type PiStateSnapshot = { sessionId?: unknown; sessionFile?: unknown }
      let state: PiStateSnapshot | null = null
      try {
        state = (await proc.getState()) as PiStateSnapshot | null
      } catch {
        state = null
      }

      const sessionId = typeof state?.sessionId === 'string' ? state.sessionId : crypto.randomUUID()
      const sessionFile = typeof state?.sessionFile === 'string' ? state.sessionFile : null

      if (sessionFile) {
        this.store.upsert({ sessionId, cwd: params.cwd, sessionFile })
      }

      const session = new PiAcpSession({
        sessionId,
        cwd: params.cwd,
        mcpServers: params.mcpServers,
        proc,
        conn: params.conn,
        fileCommands: params.fileCommands ?? [],
        autoTitle: true,
        mcpInjection,
        clientCapabilities: params.clientCapabilities,
        sessionFile
      })

      this.sessions.set(sessionId, session)
      if (mcpInjection?.degraded) {
        session.emitMcpInjectionDegraded()
      }
      return session
    } catch (error) {
      proc.dispose()
      mcpInjection?.cleanup()
      throw error
    }
  }

  get(sessionId: string): PiAcpSession {
    const s = this.maybeGet(sessionId)
    if (!s) throw AgentError.invalidParams(`Unknown sessionId: ${sessionId}`)
    return s
  }

  /**
   * Used by session/load: create a session object bound to an existing sessionId/proc
   * if it isn't already registered.
   */
  getOrCreate(
    sessionId: string,
    params: SessionCreateParams & { proc: PiRpcProcess; mcpInjection?: McpInjectionPlanner | null; sessionFile?: string | null }
  ): PiAcpSession {
    const existing = this.maybeGet(sessionId)
    if (existing) return existing

    const session = new PiAcpSession({
      sessionId,
      cwd: params.cwd,
      mcpServers: params.mcpServers,
      proc: params.proc,
      conn: params.conn,
      fileCommands: params.fileCommands ?? [],
      autoTitle: false,
      mcpInjection: params.mcpInjection,
      clientCapabilities: params.clientCapabilities,
      sessionFile: params.sessionFile
    })

    this.sessions.set(sessionId, session)
    return session
  }
}
