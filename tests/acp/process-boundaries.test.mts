import test from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PiRpcProcess } from '../../src/pi-rpc/process.ts'
import { PI_ACP_MCP_DESCRIPTOR_ENV } from '../../src/pi-rpc/mcp-injection.ts'
import { buildStartupInfo } from '../../src/acp/core/startup-info.ts'

// The fake Pi runs as a real Node child, including on Linux with the Windows launcher branch selected.
test('RPC, MCP version probe and startup capture hide windows and isolate child environments', async t => {
  const root = mkdtempSync(join(tmpdir(), 'pi-acp boundary '))
  const script = join(root, 'pi.cjs')
  const launcher = join(root, 'pi.cmd')
  writeFileSync(launcher, '@echo off\r\n"%_prog%" "%dp0%\\pi.cjs" %*\r\n')
  writeFileSync(script, `
if (process.argv.includes('--version')) {
  console.log('1.10.0')
} else {
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const cmd = JSON.parse(line)
    console.log(JSON.stringify({ type: 'response', id: cmd.id, command: cmd.type, success: true, data: { env: process.env, argv: process.argv.slice(2) } }))
  })
}
`)
  const originalEnv = process.env
  const originalPlatform = process.platform
  const herdrKeys = ['HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET', 'HC_SOCKET', 'HERDR_ENV', 'hc_terminal_id']
  process.env = {
    ...process.env,
    ...Object.fromEntries(herdrKeys.map(key => [key, 'parent-terminal'])),
    [PI_ACP_MCP_DESCRIPTOR_ENV]: 'parent-descriptor',
    PI_ACP_PI_COMMAND: launcher,
    PI_CODING_AGENT_DIR: root,
    PI_ACP_BOUNDARY_TEST: 'preserved'
  }
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const spawn = t.mock.method(childProcess, 'spawn')
  syncBuiltinESMExports()
  const procs: PiRpcProcess[] = []
  const exits: Promise<unknown>[] = []
  let cleanups = 0
  try {
    for (const descriptorPath of [null, join(root, 'client-mcp.json')]) {
      const proc = await PiRpcProcess.spawn({
        cwd: root,
        piCommand: launcher,
        mcpInjection: descriptorPath ? { descriptorPath, serverNames: ['client'], warnings: [], cleanup: () => { cleanups++ } } : undefined
      })
      procs.push(proc)
      const state = await proc.getState() as { env: NodeJS.ProcessEnv; argv: string[] }
      for (const key of herdrKeys) assert.equal(state.env[key], undefined)
      assert.equal(state.env[PI_ACP_MCP_DESCRIPTOR_ENV], descriptorPath ?? undefined)
      assert.equal(state.env.PI_CODING_AGENT_DIR, root)
      assert.equal(state.env.PI_ACP_BOUNDARY_TEST, 'preserved')
      assert.deepEqual(state.argv.slice(0, 3), ['--mode', 'rpc', '--no-themes'])
      assert.equal(state.argv.includes('-e'), Boolean(descriptorPath))
    }
    const info = await buildStartupInfo({ cwd: root, fileCommands: [], updateNotice: null })
    assert.match(info, /pi v1\.10\.0/)
    assert.equal(spawn.mock.calls.length, 4, 'two RPC children plus MCP and startup probes')
    for (const call of spawn.mock.calls) {
      const [command, args, options] = call.arguments as [string, string[], childProcess.SpawnOptions]
      assert.equal(command, process.execPath)
      assert.equal(args[0], script)
      assert.equal(options.windowsHide, true)
      for (const key of herdrKeys) assert.equal(options.env?.[key], undefined)
      if (args.includes('--version')) assert.equal(options.env?.[PI_ACP_MCP_DESCRIPTOR_ENV], undefined)
    }
    for (const key of herdrKeys) assert.equal(process.env[key], 'parent-terminal')
    assert.equal(process.env[PI_ACP_MCP_DESCRIPTOR_ENV], 'parent-descriptor')
  } finally {
    for (const call of spawn.mock.calls) {
      const child = call.result as childProcess.ChildProcess
      if (child.exitCode === null && child.signalCode === null) exits.push(new Promise(resolve => child.once('close', resolve)))
    }
    for (const proc of procs) proc.dispose()
    await Promise.all(exits)
    spawn.mock.restore()
    syncBuiltinESMExports()
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    process.env = originalEnv
    rmSync(root, { recursive: true, force: true })
  }
  assert.ok(cleanups > 0, 'MCP descriptor cleanup is preserved')
})
