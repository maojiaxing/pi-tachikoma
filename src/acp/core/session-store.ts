import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getPiAcpSessionMapPath } from './paths.ts'

const LOCK_TIMEOUT_MS = 5_000
const LOCK_STALE_MS = 10_000
const LOCK_RETRY_MS = 10
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4))

export type StoredSession = {
  sessionId: string
  cwd: string
  sessionFile: string
  updatedAt: string
}

type SessionMapFile = {
  version: 1
  sessions: Record<string, StoredSession>
}

function ensureParentDir(path: string) {
  mkdirSync(dirname(path), { recursive: true })
}

function loadFile(path: string): SessionMapFile {
  try {
    const raw = readFileSync(path, 'utf-8')
    const parsed = JSON.parse(raw) as SessionMapFile
    if (parsed?.version !== 1 || typeof parsed.sessions !== 'object' || !parsed.sessions) {
      return { version: 1, sessions: {} }
    }
    return parsed
  } catch {
    return { version: 1, sessions: {} }
  }
}

function withFileLock<T>(path: string, fn: () => T): T {
  ensureParentDir(path)
  const lockPath = `${path}.lock`
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    try {
      const fd = openSync(lockPath, 'wx')
      closeSync(fd)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) {
          unlinkSync(lockPath)
          continue
        }
      } catch {
        continue
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for session map lock: ${lockPath}`)
      Atomics.wait(sleepBuffer, 0, 0, LOCK_RETRY_MS)
    }
  }
  try {
    return fn()
  } finally {
    try {
      unlinkSync(lockPath)
    } catch {
      // ignore
    }
  }
}

export function writeJsonAtomic(path: string, data: object): void {
  // Write-and-rename so a concurrent adapter process never reads a torn file.
  ensureParentDir(path)
  const tmp = join(dirname(path), `.${process.pid}-${randomUUID()}.tmp`)
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf-8')
    renameSync(tmp, path)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      // ignore
    }
    throw error
  }
}

export class SessionStore {
  private readonly path: string

  constructor(path = getPiAcpSessionMapPath()) {
    this.path = path
  }

  get(sessionId: string): StoredSession | null {
    const db = loadFile(this.path)
    return db.sessions[sessionId] ?? null
  }

  upsert(entry: { sessionId: string; cwd: string; sessionFile: string }): void {
    withFileLock(this.path, () => {
      const db = loadFile(this.path)
      db.sessions[entry.sessionId] = {
        sessionId: entry.sessionId,
        cwd: entry.cwd,
        sessionFile: entry.sessionFile,
        updatedAt: new Date().toISOString()
      }
      writeJsonAtomic(this.path, db)
    })
  }

  delete(sessionId: string): void {
    withFileLock(this.path, () => {
      const db = loadFile(this.path)
      if (!db.sessions[sessionId]) return
      delete db.sessions[sessionId]
      writeJsonAtomic(this.path, db)
    })
  }
}
