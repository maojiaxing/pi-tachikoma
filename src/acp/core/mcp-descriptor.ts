import { randomUUID } from 'node:crypto'
import { closeSync, openSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentError, type BindMcp, type McpBinding, type McpServer, type McpServerAcp, type McpServerStdio } from './contracts.ts'
import { PI_ACP_MCP_DESCRIPTOR_ENV, type McpInjectionPlanner } from '../../pi-rpc/mcp-injection.ts'

export { PI_ACP_MCP_DESCRIPTOR_ENV }
export type { McpInjectionPlanner }

// Also cover descriptors prepared for sessions that are still starting at adapter shutdown.
const descriptorCleanups = new Set<() => void>()
process.once('exit', () => {
  for (const cleanup of descriptorCleanups) cleanup()
})

export type PiMcpServerConfig = {
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  protocol?: '2026-07-28'
  headers?: Record<string, string>
}

export type McpDescriptor = {
  mcpServers: Record<string, PiMcpServerConfig>
}

function pairsToMap(pairs: unknown): Record<string, string> {
  const map: Record<string, string> = {}
  if (!Array.isArray(pairs)) return map
  for (const pair of pairs) {
    if (typeof pair?.name === 'string' && typeof pair?.value === 'string') {
      // ACP values are literals; pi treats !commands and $references as configuration expressions.
      map[pair.name] = pair.value.replace(/\$/g, () => '$$').replace(/^!/, () => '$!')
    }
  }
  return map
}

/**
 * Translate ACP `session/new` / `session/load` mcpServers into pi's native
 * `mcpServers` entry shape. Skipped entries come back as warnings.
 */
export function buildMcpDescriptor(servers: readonly McpServer[], binding?: McpBinding): {
  descriptor: McpDescriptor | null
  warnings: string[]
} {
  const entries: Record<string, PiMcpServerConfig> = {}
  const warnings: string[] = []

  for (const server of servers ?? []) {
    const name = typeof server?.name === 'string' ? server.name : ''
    if (!name) {
      warnings.push('skipped an MCP server entry without a name')
      continue
    }
    if (entries[name]) {
      warnings.push(`skipped duplicate MCP server "${name}"`)
      continue
    }

    if ('type' in server) {
      if (server.type === 'http') {
        if (typeof server.url !== 'string' || !server.url) {
          warnings.push(`skipped MCP server "${name}": missing URL`)
          continue
        }
        entries[name] = { url: server.url, headers: pairsToMap(server.headers) }
        continue
      }
      const endpoint = server.type === 'acp' && binding?.endpoints.get(name)
      if (endpoint) {
        entries[name] = { url: endpoint.url, headers: pairsToMap(endpoint.headers), protocol: '2026-07-28' }
        continue
      }
      warnings.push(`skipped MCP server "${name}": transport "${String(server.type)}" is not supported`)
      continue
    }

    const stdio = server as McpServerStdio
    if (typeof stdio.command !== 'string' || !stdio.command) {
      warnings.push(`skipped MCP server "${name}": missing command`)
      continue
    }

    entries[name] = {
      command: stdio.command,
      args: [...(stdio.args ?? [])],
      env: pairsToMap(stdio.env)
    }
  }

  const descriptor: McpDescriptor | null = Object.keys(entries).length ? { mcpServers: entries } : null
  return { descriptor, warnings }
}

export function validateMcpServers(servers: readonly McpServer[] = []): McpServerAcp[] {
  const acp: McpServerAcp[] = []
  // Pi maps hyphens to underscores in tool namespaces but preserves case.
  const namespace = (name: string) => name.replaceAll('-', '_')
  const counts = new Map<string, number>()
  for (const { name } of servers) {
    if (typeof name !== 'string') continue
    const key = namespace(name)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  for (const server of servers) {
    if (!('type' in server) || server.type !== 'acp') continue
    const { name, serverId } = server
    // Match Pi's native namespace constraints rather than losing a binding at registration.
    if (typeof name !== 'string' || !/^[A-Za-z0-9_-]+$/.test(name) || name in Object.prototype ||
        counts.get(namespace(name)) !== 1 || typeof serverId !== 'string' || !serverId.trim()) {
      throw AgentError.invalidParams('ACP MCP servers require a unique Pi server name and nonempty serverId')
    }
    acp.push({ type: 'acp', name, serverId })
  }
  return acp
}

export async function prepareSessionMcp(servers: McpServer[], bind?: BindMcp): Promise<McpInjectionPlanner> {
  const acp = validateMcpServers(servers)
  if (!acp.length) return prepareMcpInjection(servers)
  if (!bind) throw AgentError.invalidParams('No ACP MCP connection')
  const binding = await bind(acp)
  try {
    binding.signal.throwIfAborted()
    return prepareMcpInjection(servers, binding)
  } catch (error) {
    binding.revoke()
    throw error
  }
}

/**
 * Build the descriptor and write it to a session-scoped temp file for the bundled
 * pi extension (`src/acp/mcp-bootstrap.ts` / `dist/mcp-bootstrap.mjs`) to read.
 * Warnings are echoed to stderr so ACP hosts that capture agent stderr see them.
 */
export function prepareMcpInjection(servers: readonly McpServer[] | undefined, binding?: McpBinding): McpInjectionPlanner {
  const { descriptor, warnings } = buildMcpDescriptor(servers ?? [], binding)
  const serverNames = Object.keys(descriptor?.mcpServers ?? {})

  for (const warning of warnings) console.warn(`[pi-acp] MCP injection: ${warning}`)

  if (!descriptor) {
    binding?.revoke()
    return { descriptorPath: null, serverNames: [], warnings, cleanup: () => {} }
  }

  const descriptorPath = join(tmpdir(), `pi-acp-mcp-${randomUUID()}.json`)
  let created = false
  const cleanup = () => {
    binding?.signal.removeEventListener('abort', cleanup)
    binding?.revoke()
    if (!created) return
    try {
      unlinkSync(descriptorPath)
      created = false
      descriptorCleanups.delete(cleanup)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        created = false
        descriptorCleanups.delete(cleanup)
      }
    }
  }

  try {
    const fd = openSync(descriptorPath, 'wx', 0o600)
    created = true
    descriptorCleanups.add(cleanup)
    try {
      writeFileSync(fd, JSON.stringify(descriptor))
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    cleanup()
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'unknown error'
    const warning = `could not write MCP descriptor (${code}); continuing without client MCP servers`
    warnings.push(warning)
    console.warn(`[pi-acp] MCP injection: ${warning}`)
    return { descriptorPath: null, serverNames: [], warnings, cleanup }
  }

  if (!binding) return { descriptorPath, serverNames, warnings, cleanup }
  binding.signal.addEventListener('abort', cleanup, { once: true })
  const sensitive = [...binding.endpoints.values()].flatMap(({ url, headers }) =>
    [url, ...headers.map(header => header.value.replace(/^Bearer /, ''))])
  const redact = (line: string) => sensitive.reduce((text, value) => text.replaceAll(value, '[redacted]'), line)
  return { descriptorPath, serverNames, warnings, cleanup, signal: binding.signal, redact }
}
