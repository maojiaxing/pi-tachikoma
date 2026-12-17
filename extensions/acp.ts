import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

export default function acpExtension(pi: ExtensionAPI): void {
  pi.registerFlag('acp', { type: 'boolean', default: false, description: 'Serve ACP on stdio (requires --mode rpc)' })
  pi.on('session_start', async (event, ctx) => {
    if (event.reason !== 'startup' || pi.getFlag('acp') !== true) return
    if (ctx.mode !== 'rpc') {
      process.stderr.write('ACP requires: pi --mode rpc --acp\n')
      return
    }

    try {
      const bundle = fileURLToPath(new URL('../dist/acp/server.mjs', import.meta.url))
      const child = spawn(process.execPath, [bundle], {
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'], windowsHide: true
      })
      let deadline: NodeJS.Timeout | undefined
      const stop = () => {
        if (deadline) return
        deadline = setTimeout(() => child.kill('SIGKILL'), 5000)
        if (child.connected) child.disconnect()
      }
      const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM']
      if (process.platform !== 'win32') signals.push('SIGHUP')
      for (const signal of signals) process.on(signal, stop)
      try {
        const [code, signal] = await once(child, 'close')
        if (code !== 0) process.stderr.write(`ACP service exited: ${signal ?? code}\n`)
        // Returning would let Pi install a second reader on the editor's stdin.
        process.exit(code ?? 1)
      } finally {
        clearTimeout(deadline)
        for (const signal of signals) process.off(signal, stop)
      }
    } catch (error) {
      process.stderr.write(`Cannot run ACP service: ${error}\n`)
      process.exit(1)
    }
  })
}
