import { AgentError } from './contracts.ts'

/** Parse an integer env override, falling back to the given default. */
function respawnEnvInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number.parseInt(raw, 10)
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

/**
 * Respawn guard for on-demand recovery (codex AppServerRecovery pattern): a stored
 * session whose pi process keeps dying must not be respawned without bound. Each
 * restore attempt acquires a per-session slot; strikes are isolated per session so
 * one bad session cannot lock out others. Tunable via PI_ACP_RESPAWN_* env vars.
 */
export class RespawnGuard {
  private readonly attempts = new Map<string, number[]>()

  // Env overrides are read per attempt (not at construction) so operators
  // and tests can tune them after module load.
  private get windowMs(): number {
    return respawnEnvInt('PI_ACP_RESPAWN_WINDOW_MS', 10 * 60 * 1000)
  }
  private get maxAttempts(): number {
    return respawnEnvInt('PI_ACP_RESPAWN_MAX_ATTEMPTS', 3)
  }

  /**
   * Records a restore attempt, refusing spawns beyond the per-session budget.
   * Synchronous by design: the common path must not add microtasks before the
   * spawn call. No sleep-based backoff: fast consecutive restores are legitimate
   * (client reloads, test flows), and the budget cap already bounds a crash loop.
   */
  tryAcquire(sessionId: string): void {
    const now = Date.now()
    const windowStart = now - this.windowMs
    const attempts = (this.attempts.get(sessionId) ?? []).filter(ts => ts >= windowStart)
    if (attempts.length >= this.maxAttempts) {
      const message = `pi respawn budget exhausted for session ${sessionId}: ${attempts.length} restore attempts within ${Math.round(this.windowMs / 1000)}s; refusing another respawn until the window clears`
      process.stderr.write(`[pi-acp] ${message}\n`)
      throw AgentError.internalError({ reason: 'respawn_budget_exhausted' }, message)
    }
    attempts.push(now)
    this.attempts.set(sessionId, attempts)
  }
}
