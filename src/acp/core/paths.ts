import { homedir } from 'node:os'
import { join } from 'node:path'

export function getPiAgentDir(): string {
  const dir = process.env.PI_CODING_AGENT_DIR
  if (!dir) return join(homedir(), '.pi', 'agent')
  if (dir === '~') return homedir()
  return dir.startsWith('~/') || (process.platform === 'win32' && dir.startsWith('~\\')) ? join(homedir(), dir.slice(2)) : dir
}

/**
 * Storage owned by the ACP adapter under the active Pi agent directory.
 */
export function getPiAcpDir(): string {
  return join(getPiAgentDir(), 'acp')
}

export function getPiAcpSessionMapPath(): string {
  return join(getPiAcpDir(), 'session-map.json')
}
