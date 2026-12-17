import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const isolatedAgentDir = mkdtempSync(join(tmpdir(), 'tachikoma-acp-smoke-agent-'))
export const smokeCwd = mkdtempSync(join(tmpdir(), 'tachikoma-acp-smoke-project-'))
process.on('exit', () => {
  rmSync(isolatedAgentDir, { recursive: true, force: true })
  rmSync(smokeCwd, { recursive: true, force: true })
})

let buildPromise

export function buildOnce() {
  buildPromise ??= new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['scripts/acp/assets.mjs', '--write'], { stdio: 'inherit', cwd })
    p.on('error', reject)
    p.on('exit', code => (code === 0 ? resolve() : reject(new Error(`build failed: ${code}`))))
  })
  return buildPromise
}

/** Spawn the built ACP adapter with an NDJSON message reader. */
export async function startAgent({ build = true, env = process.env, echo = true } = {}) {
  if (build) await buildOnce()

  const child = spawn('pi', ['-e', join(cwd, 'extensions/acp.ts'), '--mode', 'rpc', '--acp'], {
    cwd,
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...env, HOME: isolatedAgentDir, USERPROFILE: isolatedAgentDir, PI_CODING_AGENT_DIR: env.PI_CODING_AGENT_DIR ?? isolatedAgentDir }
  })
  child.stdout.setEncoding('utf8')
  if (echo) child.stdout.on('data', chunk => process.stdout.write(chunk))

  let buffer = ''
  const messages = []
  const listeners = []
  const taps = []
  const consume = text => {
    buffer += text
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''

    for (const line of lines) handleLine(line)
  }

  child.stdout.on('data', consume)
  child.on('close', () => {
    if (buffer.trim()) handleLine(buffer)
  })

  function handleLine(line) {
    if (!line.trim()) return
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    for (const tap of taps) tap(message)
    const listener = listeners.shift()
    if (listener) listener(message)
    else messages.push(message)
  }

  const next = () =>
    new Promise((resolve, reject) => {
      let listener
      const timer = setTimeout(() => {
        const index = listeners.indexOf(listener)
        if (index >= 0) listeners.splice(index, 1)
        reject(new Error('timed out waiting for a message'))
      }, 90_000)
      const queued = messages.shift()
      if (queued) {
        clearTimeout(timer)
        resolve(queued)
        return
      }
      listener = message => {
        clearTimeout(timer)
        resolve(message)
      }
      listeners.push(listener)
    })

  return {
    child,
    messages,
    send: obj => void child.stdin.write(JSON.stringify(obj) + '\n'),
    onMessage: cb => taps.push(cb),
    next,
    async waitFor(predicate) {
      for (;;) {
        const message = await next()
        if (predicate(message)) return message
      }
    },
    stop() {
      child.kill('SIGTERM')
    }
  }
}
