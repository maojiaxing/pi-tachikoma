import { lstatSync, readdirSync, rmSync, unlinkSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { hasLinkedSessionPath, isNestedPiSessionFile, isValidSessionId, readPiSessionHeader } from './pi-sessions.ts'

function artifactDirectory(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Refusing non-directory or linked session artifacts: ${path}`)
  return true
}

export function deletePiSessionFiles(sessionFile: string, sessionId: string): void {
  if (!isValidSessionId(sessionId) || isNestedPiSessionFile(sessionFile)) throw new Error('Invalid parent session')
  const file = resolve(sessionFile)
  if (hasLinkedSessionPath(file)) throw new Error(`Refusing linked session path: ${file}`)
  const stat = lstatSync(file, { throwIfNoEntry: false })
  const header = stat ? readPiSessionHeader(file) : null
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || !header)) throw new Error(`Invalid session file: ${file}`)

  // ACP mappings may use an alias; Tachikoma writes artifacts under the Pi header ID.
  const parentId = header?.sessionId ?? sessionId
  const directory = dirname(file)
  for (const name of ['subagents', 'workflows']) {
    const root = join(directory, name)
    if (artifactDirectory(root)) rmSync(join(root, parentId), { recursive: true, force: true })
  }

  const worktrees = join(directory, 'worktree-sessions')
  if (artifactDirectory(worktrees)) {
    for (const entry of readdirSync(worktrees, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const clone = join(worktrees, entry.name)
      const parent = readPiSessionHeader(clone)?.parentSession
      if (!parent || !isAbsolute(parent)) continue
      const parentPath = resolve(parent)
      const matches = process.platform === 'win32' ? parentPath.toLowerCase() === file.toLowerCase() : parentPath === file
      if (matches) unlinkSync(clone)
    }
  }

  // Keep the parent file and mapping until cleanup succeeds so a failed delete can be retried.
  try {
    unlinkSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
