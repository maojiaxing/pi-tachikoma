import { getPiCommand, resolveWindowsLauncher } from '../../pi-rpc/command.ts'

export type AuthMethod = {
  id: string
  name: string
  description?: string | null
  type?: 'terminal'
  args?: string[]
  env?: Record<string, string>
  _meta?: Record<string, unknown> | null
}

export const PI_SETUP_METHOD_ID = 'pi_terminal_login'

export function getAuthMethods(opts?: { supportsTerminalAuthMeta?: boolean }): AuthMethod[] {
  // Standard auth appends args to the ACP invocation. Only advertise clients that can launch Pi separately.
  if (!opts?.supportsTerminalAuthMeta) return []
  const cmd = getPiCommand(process.env.PI_ACP_PI_COMMAND)
  const launch = resolveWindowsLauncher(cmd) ?? { command: cmd, args: [] }
  return [{
    id: PI_SETUP_METHOD_ID,
    name: 'Launch pi in the terminal',
    description: 'Start pi in an interactive terminal to configure API keys or login',
    _meta: { 'terminal-auth': { ...launch, label: 'Launch pi' } }
  }]
}
