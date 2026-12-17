import { randomUUID } from 'node:crypto'
import { appendFileSync, readdirSync, readFileSync, statSync, lstatSync, realpathSync, openSync, readSync, closeSync, existsSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { getPiAgentDir } from './paths.ts'
import { dirname, join, relative, resolve, isAbsolute, sep } from 'node:path'
import { promptToSessionTitle } from './translate/prompt.ts'

export type PiSessionListItem = {
  sessionId: string
  cwd: string
  title: string | null
  updatedAt: string | null
  sessionFile: string
}

const DEFAULT_TAIL_BYTES = 256 * 1024
const DEFAULT_HEAD_BYTES = 64 * 1024
const NESTED_SESSION_DIRS = new Set(['subagents', 'workflows', 'worktree-sessions'])
const sessionFiles = new Map<string, string>()
let cachedSessionsDir: string | undefined

export function isValidSessionId(sessionId: string): boolean {
  return typeof sessionId === 'string' && /^[\w-]+$/.test(sessionId)
}

export function isNestedPiSessionFile(file: string): boolean {
  const root = resolve(getPiSessionsDir())
  const nested = (base: string, path: string) => relative(base, dirname(path)).split(sep).some(segment => NESTED_SESSION_DIRS.has(segment))
  if (nested(root, resolve(file))) return true
  try {
    return nested(realpathSync(root), realpathSync(file))
  } catch {
    return false
  }
}

function sessionFileCache(): Map<string, string> {
  const root = resolve(getPiSessionsDir())
  if (root !== cachedSessionsDir) {
    sessionFiles.clear()
    cachedSessionsDir = root
  }
  return sessionFiles
}

export function hasLinkedSessionPath(file: string): boolean {
  const root = resolve(getPiSessionsDir())
  const pathFromRoot = relative(root, resolve(file))
  const segments = pathFromRoot.split(sep)
  // Explicit custom session files outside the managed root remain supported.
  if (segments[0] === '..' || isAbsolute(pathFromRoot)) return false
  let path = root
  for (const segment of segments) {
    path = join(path, segment)
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return true
  }
  return false
}

function readSessionDirFromSettings(agentDir: string): string | null {
  const settingsPath = join(agentDir, 'settings.json')
  try {
    if (!existsSync(settingsPath)) return null
    const raw = readFileSync(settingsPath, 'utf8')
    const data = JSON.parse(raw) as unknown
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null

    const sessionDir = (data as Record<string, unknown>).sessionDir
    if (typeof sessionDir !== 'string' || !sessionDir.trim()) return null

    return isAbsolute(sessionDir) ? sessionDir : resolve(agentDir, sessionDir)
  } catch {
    return null
  }
}

export function getPiSessionsDir(): string {
  const agentDir = getPiAgentDir()
  return readSessionDirFromSettings(agentDir) ?? join(agentDir, 'sessions')
}

function walkJsonlFiles(dir: string, out: string[], includeNested = false) {
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory() && (includeNested || !NESTED_SESSION_DIRS.has(entry.name))) walkJsonlFiles(path, out, includeNested)
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) out.push(path)
  }
}

function parseJsonLine(line: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(line) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * Stream non-empty lines from the start of a jsonl file in bounded chunks.
 * `onLine` returns true to stop early; `maxBytes` caps total reads
 * (files without a newline inside the cap stop there, like a head window).
 */
function scanLines(
  path: string,
  opts: { maxLines?: number; maxBytes?: number; chunkBytes?: number },
  onLine: (obj: Record<string, unknown> | null, raw: string) => boolean | void
): void {
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch {
    return
  }

  try {
    const buf = Buffer.alloc(opts.chunkBytes ?? 256 * 1024)
    let leftover = ''
    let offset = 0
    let count = 0
    let stop = false

    const visit = (raw: string): boolean => {
      const line = raw.trim()
      if (!line) return false
      count++
      if (onLine(parseJsonLine(line), line)) return true
      return opts.maxLines !== undefined && count >= opts.maxLines
    }

    while (!stop) {
      if (opts.maxBytes !== undefined && offset >= opts.maxBytes) break
      const readLength = opts.maxBytes !== undefined ? Math.min(buf.length, opts.maxBytes - offset) : buf.length
      const n = readSync(fd, buf, 0, readLength, offset)
      if (n <= 0) break
      offset += n

      const chunk = leftover + buf.subarray(0, n).toString('utf8')
      const lines = chunk.split(/\r?\n/)
      leftover = lines.pop() ?? ''

      for (const raw of lines) {
        if (visit(raw)) {
          stop = true
          break
        }
      }
    }

    if (!stop && leftover.trim()) visit(leftover)
  } catch {
    // ignore unreadable content
  } finally {
    try {
      closeSync(fd)
    } catch {
      // ignore
    }
  }
}

function readFirstLine(path: string): string | null {
  // Bounded head window; a session header line is always well inside it.
  let first: string | null = null
  scanLines(path, { maxLines: 1, maxBytes: DEFAULT_HEAD_BYTES }, (_obj, raw) => {
    first = raw
    return true
  })
  return first
}

function readTail(path: string, tailBytes = DEFAULT_TAIL_BYTES): string {
  const st = statSync(path)
  const start = Math.max(0, st.size - tailBytes)
  const len = st.size - start

  const fd = openSync(path, 'r')
  try {
    const buf = Buffer.alloc(len)
    const n = readSync(fd, buf, 0, buf.length, start)
    return buf.subarray(0, n).toString('utf8')
  } finally {
    try {
      closeSync(fd)
    } catch {
      // ignore
    }
  }
}

export function appendPiSessionTitle(path: string, title: string): void {
  let parentId: string | null = null
  scanLines(path, {}, obj => {
    if (obj?.type !== 'session' && typeof obj?.id === 'string') parentId = obj.id
  })
  const separator = readTail(path, 1).endsWith('\n') ? '' : '\n'
  appendFileSync(path, `${separator}${JSON.stringify({ type: 'session_info', id: randomUUID(), parentId, timestamp: new Date().toISOString(), name: title })}\n`, 'utf8')
}

export function readPiSessionHeader(path: string): { sessionId: string; cwd: string; parentSession?: string } | null {
  const firstLine = readFirstLine(path)
  const obj = firstLine ? parseJsonLine(firstLine) : null
  if (!obj || obj.type !== 'session') return null
  const sessionId = typeof obj.id === 'string' ? obj.id : null
  const cwd = typeof obj.cwd === 'string' ? obj.cwd : null
  if (!sessionId || !isValidSessionId(sessionId) || !cwd) return null
  return { sessionId, cwd, ...(typeof obj.parentSession === 'string' ? { parentSession: obj.parentSession } : {}) }
}

/** A session_info name, including the empty string (pi's cleared marker);
 * null when the entry is not a named session_info. A cleared name blocks older
 * saved names; the caller's `||` then falls back to a synthesized title. */
function sessionInfoName(obj: Record<string, unknown> | null): string | null {
  if (!obj || obj.type !== 'session_info' || typeof obj.name !== 'string') return null
  return obj.name.trim()
}

function pickTitleFromTail(tail: string): string | null {
  // Try to find the *latest* session_info entry (stores the user-provided name).
  // We scan backwards line-by-line; an empty name ("cleared") wins here too.
  const lines = tail.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const name = sessionInfoName(parseJsonLine(lines[i]))
    if (name !== null) return name
  }
  return null
}

function scanSessionInfoNameFromFile(path: string): string | null {
  // Fallback when the session_info entry is older than our tail window.
  // Scan the whole file and remember the last session_info name.
  let lastName: string | null = null
  scanLines(path, {}, obj => {
    const name = sessionInfoName(obj)
    if (name !== null) lastName = name
  })
  return lastName
}

function pickUpdatedAtFromTail(tail: string): string | null {
  // pi's `/resume` effectively orders sessions by last *message* activity.
  // We scan backwards and pick the timestamp of the most recent entry with type === "message".
  const lines = tail.split(/\r?\n/)

  // 1) Prefer the most recent message entry.
  for (let i = lines.length - 1; i >= 0; i--) {
    const obj = parseJsonLine(lines[i])
    if (!obj || obj.type !== 'message' || typeof obj.timestamp !== 'string') continue
    const d = new Date(obj.timestamp)
    if (Number.isFinite(d.getTime())) return d.toISOString()
  }

  // 2) Fallback: any valid timestamp (covers sessions that somehow have no messages).
  for (let i = lines.length - 1; i >= 0; i--) {
    const obj = parseJsonLine(lines[i])
    if (!obj || typeof obj.timestamp !== 'string') continue
    const d = new Date(obj.timestamp)
    if (Number.isFinite(d.getTime())) return d.toISOString()
  }

  return null
}

function pickFallbackTitleFromHead(path: string): string | null {
  // Fallback to first user message, bounded to the first 2000 lines (streamed,
  // never a whole-file read).
  let title: string | null = null
  scanLines(path, { maxLines: 2000 }, obj => {
    if (!obj || obj.type !== 'message') return
    const message = obj.message as { role?: unknown; content?: unknown } | undefined
    if (!message || message.role !== 'user') return
    const content = message.content
    if (typeof content === 'string') {
      title = promptToSessionTitle([{ type: 'text', text: content }])
    } else if (Array.isArray(content)) {
      title = promptToSessionTitle(
        content.filter(
          (block: unknown): block is { type: 'text'; text: string } =>
            typeof block === 'object' &&
            block !== null &&
            'type' in block &&
            block.type === 'text' &&
            'text' in block &&
            typeof block.text === 'string'
        )
      )
    }
    return Boolean(title)
  })
  return title
}

export function readPiSessionConfigSelection(path: string): { model?: string; thinkingLevel?: string } {
  const selection: { model?: string; thinkingLevel?: string } = {}
  scanLines(path, {}, entry => {
    if (!entry) return
    if (entry.type === 'model_change' && typeof entry.provider === 'string' && typeof entry.modelId === 'string') {
      selection.model = `${entry.provider}/${entry.modelId}`
    } else if (entry.type === 'thinking_level_change' && typeof entry.thinkingLevel === 'string') {
      selection.thinkingLevel = entry.thinkingLevel
    }
  })
  return selection
}

export function readPiSessionTitle(path: string, tail?: string): string | null {
  try {
    const name = pickTitleFromTail(tail ?? readTail(path)) ?? scanSessionInfoNameFromFile(path)
    return name || pickFallbackTitleFromHead(path)
  } catch {
    return null
  }
}

function readPiSession(file: string): PiSessionListItem | null {
  const header = readPiSessionHeader(file)
  if (!header) return null

  let updatedAt: string | null = null
  let title: string | null = null
  try {
    const tail = readTail(file)
    title = readPiSessionTitle(file, tail)
    updatedAt = pickUpdatedAtFromTail(tail)
  } catch {
    // ignore
  }

  if (!updatedAt) {
    try {
      updatedAt = statSync(file).mtime.toISOString()
    } catch {
      // The file may have disappeared during discovery.
    }
  }
  return { sessionId: header.sessionId, cwd: header.cwd, title, updatedAt, sessionFile: file }
}

export function listPiSessions(): PiSessionListItem[] {
  const files: string[] = []
  walkJsonlFiles(resolve(getPiSessionsDir()), files)
  const items = files.map(readPiSession).filter((item): item is PiSessionListItem => item !== null)
  items.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))

  const cache = sessionFileCache()
  cache.clear()
  for (const item of items) {
    if (!cache.has(item.sessionId)) cache.set(item.sessionId, item.sessionFile)
  }
  return items
}

export function findPiSession(sessionId: string): PiSessionListItem | null {
  if (!isValidSessionId(sessionId)) return null
  const cache = sessionFileCache()
  const file = cache.get(sessionId)
  if (file && existsSync(file)) {
    try {
      const item = !hasLinkedSessionPath(file) && !isNestedPiSessionFile(file) ? readPiSession(file) : null
      if (item?.sessionId === sessionId) return item
    } catch {
      // A removed or inaccessible cached path must go through discovery again.
    }
  }
  cache.delete(sessionId)
  return listPiSessions().find(item => item.sessionId === sessionId) ?? null
}

export function findNestedPiSessionFile(sessionId: string): string | null {
  if (!isValidSessionId(sessionId)) return null
  const files: string[] = []
  // Only deletion misses inspect excluded files, to distinguish hidden IDs from genuinely absent ones.
  walkJsonlFiles(resolve(getPiSessionsDir()), files, true)
  return files.find(file => isNestedPiSessionFile(file) && readPiSessionHeader(file)?.sessionId === sessionId) ?? null
}

export function findPiSessionFile(sessionId: string): string | null {
  return findPiSession(sessionId)?.sessionFile ?? null
}
