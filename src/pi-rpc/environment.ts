import { PI_ACP_MCP_DESCRIPTOR_ENV } from './mcp-injection.ts'

export function getPiChildEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  // ACP sessions must not bind to the launching Herdr terminal or inherit another session's MCP servers.
  const excluded = new Set(['HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET', 'HC_SOCKET', 'HERDR_ENV', PI_ACP_MCP_DESCRIPTOR_ENV])
  for (const key of Object.keys(env)) {
    if (excluded.has(key.toUpperCase())) delete env[key]
  }
  return env
}
