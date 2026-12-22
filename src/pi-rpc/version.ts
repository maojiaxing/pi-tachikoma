import { type ChildProcess } from 'node:child_process'
import crossSpawn from 'cross-spawn'
import { resolveWindowsLauncher } from './command.ts'
import { getPiChildEnv } from './environment.ts'
import { PiRpcSpawnError } from './process.ts'

const MIN_PI_VERSION_FOR_MCP_INJECTION = '1.0.0'
const PI_VERSION_DEFAULT_TIMEOUT_MS = 15_000
const PI_VERSION_KILL_TIMEOUT_MS = 2_000
const PI_VERSION_MAX_OUTPUT_BYTES = 64 * 1024
const PI_ACP_VERSION_TIMEOUT_ENV = 'PI_ACP_VERSION_TIMEOUT_MS'
const PI_ACP_MCP_STRICT_ENV = 'PI_ACP_MCP_STRICT'

function versionTimeoutMs(): number {
  const raw = process.env[PI_ACP_VERSION_TIMEOUT_ENV]
  if (!raw) return PI_VERSION_DEFAULT_TIMEOUT_MS
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : PI_VERSION_DEFAULT_TIMEOUT_MS
}

function mcpStrictMode(): boolean {
  const raw = process.env[PI_ACP_MCP_STRICT_ENV]
  return raw === '1' || raw?.toLowerCase() === 'true'
}

function compareVersion(a: string, b: string): number {
  const pa = a.split('.').map(part => Number.parseInt(part, 10) || 0)
  const pb = b.split('.').map(part => Number.parseInt(part, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const da = pa[i] ?? 0
    const db = pb[i] ?? 0
    if (da > db) return 1
    if (da < db) return -1
  }
  return 0
}

const liveVersionProbes = new Set<() => void>()
process.once('exit', () => {
  for (const cleanup of liveVersionProbes) cleanup()
})

function killVersionProbeTree(child: ChildProcess): void {
  const killChild = () => {
    try {
      child.kill('SIGKILL')
    } catch {
      // The probe may already have exited.
    }
  }
  if (!child.pid) {
    killChild()
    return
  }
  if (process.platform === 'win32') {
    try {
      const killer = crossSpawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: PI_VERSION_KILL_TIMEOUT_MS,
        killSignal: 'SIGKILL'
      })
      killer.on('error', killChild)
      killer.on('exit', code => {
        if (code !== 0) killChild()
      })
    } catch {
      killChild()
    }
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    killChild()
  }
}

function probePiVersion(cmd: string, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const launcher = resolveWindowsLauncher(cmd, cwd)
    const child = crossSpawn(launcher?.command ?? cmd, [...(launcher?.args ?? []), '--version'], {
      cwd,
      windowsHide: true,
      env: getPiChildEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32'
    })
    const cleanup = () => killVersionProbeTree(child)
    liveVersionProbes.add(cleanup)
    let stdout = ''
    let stderr = ''
    let outputBytes = 0
    let settled = false
    const timer = setTimeout(() => fail(new Error('version probe timed out')), versionTimeoutMs())

    const fail = (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanup()
      child.stdout?.destroy()
      child.stderr?.destroy()
      reject(error)
    }
    const capture = (chunk: Buffer, stream: 'stdout' | 'stderr') => {
      if (settled) return
      outputBytes += chunk.length
      if (outputBytes > PI_VERSION_MAX_OUTPUT_BYTES) {
        fail(new Error('version probe output exceeded limit'))
        return
      }
      if (stream === 'stdout') stdout += chunk.toString()
      else stderr += chunk.toString()
    }
    child.stdout?.on('data', (chunk: Buffer) => capture(chunk, 'stdout'))
    child.stderr?.on('data', (chunk: Buffer) => capture(chunk, 'stderr'))
    child.on('error', () => fail(new Error('version probe could not start')))
    child.on('close', code => {
      liveVersionProbes.delete(cleanup)
      if (settled) return
      if (code !== 0) {
        fail(new Error('version probe exited unsuccessfully'))
        return
      }
      const raw = stdout.trim() || stderr.trim()
      const version = raw.replace(/^v/i, '').split(/[\s-]/)[0] ?? ''
      if (!/^\d+\.\d+\.\d+$/.test(version)) {
        fail(new Error('version probe returned an invalid version'))
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(version)
    })
  })
}

const versionCache = new Map<string, string>()
const versionInFlight = new Map<string, Promise<string>>()

function probeKey(cmd: string, cwd: string): string {
  const launcher = resolveWindowsLauncher(cmd, cwd)
  return JSON.stringify([launcher?.command ?? cmd, launcher?.args ?? []])
}

function cachedPiVersion(cmd: string, cwd: string): Promise<string> {
  const key = probeKey(cmd, cwd)
  const cached = versionCache.get(key)
  if (cached !== undefined) return Promise.resolve(cached)
  const inFlight = versionInFlight.get(key)
  if (inFlight) return inFlight

  const probe = probePiVersion(cmd, cwd)
    .then(version => {
      versionCache.set(key, version)
      return version
    })
    .finally(() => {
      versionInFlight.delete(key)
    })
  versionInFlight.set(key, probe)
  return probe
}

export type McpInjectionProbeResult =
  | { injectable: true; version: string }
  | { injectable: false; reason: string }

/** Refuse known old pi versions, but degrade gracefully when the version cannot be checked. */
export async function probeMcpInjectionSupport(cmd: string, cwd: string): Promise<McpInjectionProbeResult> {
  let version: string
  try {
    version = await cachedPiVersion(cmd, cwd)
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'version probe failed'
    if (mcpStrictMode()) {
      throw new PiRpcSpawnError(
        `Could not verify pi version for MCP injection: ${reason}. Unset ${PI_ACP_MCP_STRICT_ENV} to skip client MCP servers instead.`
      )
    }
    return { injectable: false, reason }
  }
  if (compareVersion(version, MIN_PI_VERSION_FOR_MCP_INJECTION) < 0) {
    throw new PiRpcSpawnError(
      `pi v${version} does not support MCP injection: forwarding client MCP servers requires pi >= ${MIN_PI_VERSION_FOR_MCP_INJECTION}. Update pi (\`npm install -g @earendil-works/pi-coding-agent\`) or disable client MCP servers in your ACP client.`
    )
  }
  return { injectable: true, version }
}

export async function canInjectMcpWithPi(cmd: string, cwd: string): Promise<boolean> {
  return (await probeMcpInjectionSupport(cmd, cwd)).injectable
}
