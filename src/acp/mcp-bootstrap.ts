import { readFileSync, unlinkSync } from 'node:fs'

interface PiMcpExtensionApi {
  registerMcpServer?: (name: string, config: unknown) => void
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
    } catch {
      console.warn('[pi-acp] MCP injection: failed to read descriptor')
      return
    }

    const servers =
      descriptor && typeof descriptor === 'object' && 'mcpServers' in descriptor
        ? (descriptor as { mcpServers?: unknown }).mcpServers
        : null
    if (!servers || typeof servers !== 'object') return

    // Do not pass a live bridge descriptor down to other processes or child sessions.
    if (Object.values(servers).some(config => config?.protocol === '2026-07-28')) {
      delete process.env.PI_ACP_MCP_DESCRIPTOR
      try { unlinkSync(descriptorPath) } catch { /* parent retries on cleanup */ }
    }

    if (typeof pi?.registerMcpServer !== 'function') {
      const count = Object.keys(servers).length
      console.warn(`[pi-acp] MCP injection: this pi runtime has no registerMcpServer; skipping ${count} server(s)`)
      return
    }

    for (const [name, config] of Object.entries(servers as Record<string, unknown>)) {
      try {
        pi.registerMcpServer(name, config)
      } catch {
        console.warn(`[pi-acp] MCP injection: failed to register "${name}"`)
      }
    }
  } catch {
    console.warn('[pi-acp] MCP injection: unexpected error')
  }
}
