import { readFileSync } from 'node:fs'

interface PiMcpExtensionApi {
  registerMcpServer?: (name: string, config: unknown) => void
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

// Loaded by pi via `-e` (spawned by the tachikoma-acp adapter). Registers the client-provided
// MCP servers described in PI_ACP_MCP_DESCRIPTOR using pi's native MCP support.
// Must never throw: a failed extension load is fatal in pi RPC mode, so any error
// degrades to a stderr warning and a session without injected servers.
export default function (pi?: PiMcpExtensionApi): void {
  try {
    const descriptorPath = process.env.PI_ACP_MCP_DESCRIPTOR
    if (!descriptorPath) return

    let descriptor: unknown
    try {
      descriptor = JSON.parse(readFileSync(descriptorPath, 'utf-8'))
    } catch (err) {
      console.warn(`[pi-acp] MCP injection: failed to read descriptor ${descriptorPath}: ${errorMessage(err)}`)
      return
    }

    const servers =
      descriptor && typeof descriptor === 'object' && 'mcpServers' in descriptor
        ? (descriptor as { mcpServers?: unknown }).mcpServers
        : null
    if (!servers || typeof servers !== 'object') return

    if (typeof pi?.registerMcpServer !== 'function') {
      const count = Object.keys(servers).length
      console.warn(`[pi-acp] MCP injection: this pi runtime has no registerMcpServer; skipping ${count} server(s)`)
      return
    }

    for (const [name, config] of Object.entries(servers as Record<string, unknown>)) {
      try {
        pi.registerMcpServer(name, config)
      } catch (err) {
        console.warn(`[pi-acp] MCP injection: failed to register "${name}": ${errorMessage(err)}`)
      }
    }
  } catch (err) {
    console.warn(`[pi-acp] MCP injection: unexpected error: ${errorMessage(err)}`)
  }
}
