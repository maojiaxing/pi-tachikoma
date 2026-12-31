export const PI_ACP_MCP_DESCRIPTOR_ENV = 'PI_ACP_MCP_DESCRIPTOR'

export type McpInjectionPlanner = {
  /** Absolute path of the descriptor file, or null when there is nothing to inject. */
  descriptorPath: string | null
  /** Names of the servers that made it into the descriptor. */
  serverNames: string[]
  /** Human-readable reasons for skipped servers; also written to stderr. */
  warnings: string[]
  /** Set when client MCP servers were skipped after the descriptor was prepared. */
  degraded?: boolean
  /** Aborted when the ACP binding is revoked, including during startup. */
  signal?: AbortSignal
  /** Redact ephemeral bridge details from process output. */
  redact?: (line: string) => string
  /** Revoke bindings and remove the descriptor. Safe to call more than once. */
  cleanup: () => void
}
