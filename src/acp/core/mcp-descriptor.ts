import { randomUUID } from 'node:crypto'
import { closeSync, openSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { McpServer, McpServerStdio } from './contracts.ts'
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
export function buildMcpDescriptor(servers: readonly McpServer[]): {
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
      // sse/acp and any future transports are not supported by the injection bridge.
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

/**
 * Build the descriptor and write it to a session-scoped temp file for the bundled
 * pi extension (`src/acp/mcp-bootstrap.ts` / `dist/mcp-bootstrap.mjs`) to read.
 * Warnings are echoed to stderr so ACP hosts that capture agent stderr see them.
 */
export function prepareMcpInjection(servers: readonly McpServer[] | undefined): McpInjectionPlanner {
  const { descriptor, warnings } = buildMcpDescriptor(servers ?? [])
  const serverNames = Object.keys(descriptor?.mcpServers ?? {})

  for (const warning of warnings) console.warn(`[pi-acp] MCP injection: ${warning}`)

  if (!descriptor) {
    return { descriptorPath: null, serverNames: [], warnings, cleanup: () => {} }
  }

  const descriptorPath = join(tmpdir(), `pi-acp-mcp-${randomUUID()}.json`)
  let created = false
  const cleanup = () => {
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

  return { descriptorPath, serverNames, warnings, cleanup }
}
