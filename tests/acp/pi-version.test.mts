import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PiAcpSession } from '../../src/acp/core/session.ts'
import { buildMcpStartupSection } from '../../src/acp/core/startup-info.ts'
import type { McpInjectionPlanner } from '../../src/pi-rpc/mcp-injection.ts'
import { PiRpcProcess, PiRpcSpawnError } from '../../src/pi-rpc/process.ts'
import { probeMcpInjectionSupport } from '../../src/pi-rpc/version.ts'
import { FakeAcpClient, FakePiRpcProcess } from './helpers/fakes.mts'

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'pi-acp-version-'))
  const previous = {
    timeout: process.env.PI_ACP_VERSION_TIMEOUT_MS,
    strict: process.env.PI_ACP_MCP_STRICT
  }
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    if (previous.timeout === undefined) delete process.env.PI_ACP_VERSION_TIMEOUT_MS
    else process.env.PI_ACP_VERSION_TIMEOUT_MS = previous.timeout
    if (previous.strict === undefined) delete process.env.PI_ACP_MCP_STRICT
    else process.env.PI_ACP_MCP_STRICT = previous.strict
  })
  return root
}

function makePi(root: string, name: string, body: string): string {
  const script = join(root, `${name}.cjs`)
  writeFileSync(script, body)
  if (process.platform === 'win32') {
    const launcher = join(root, `${name}.cmd`)
    writeFileSync(launcher, `@echo off\r\n"%_prog%" "${script}" %*\r\n`)
    return launcher
  }
  const launcher = join(root, name)
  writeFileSync(launcher, `#!${process.execPath}\n${body}`)
  chmodSync(launcher, 0o755)
  return launcher
}

test('MCP injection requires Pi with explicit stateless protocol support', async t => {
  const root = fixture(t)
  await assert.rejects(probeMcpInjectionSupport(makePi(root, 'old', "console.log('1.6.1')"), root), /pi >= 1.8.0/)
  assert.equal((await probeMcpInjectionSupport(makePi(root, 'min', "console.log('1.8.0')"), root)).injectable, true)
})

test('a real RPC child exit revokes its binding and removes the descriptor', { timeout: 8000 }, async t => {
  const root = fixture(t)
  const cmd = makePi(root, 'rpc-exit', `
if (process.argv.includes('--version')) console.log('1.12.0')
else require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const cmd = JSON.parse(line)
  if (cmd.type === 'abort') process.exit(0)
  console.log(JSON.stringify({ type: 'response', command: cmd.type, id: cmd.id, success: true, data: {} }))
})`)
  const signal = new AbortController()
  const path = join(root, 'descriptor.json')
  writeFileSync(path, '{}')
  const proc = await PiRpcProcess.spawn({ cwd: root, piCommand: cmd, mcpInjection: {
    descriptorPath: path, serverNames: [], warnings: [], signal: signal.signal,
    cleanup() { rmSync(path, { force: true }); signal.abort() }
  } })
  t.after(() => proc.dispose())
  assert.equal(signal.signal.aborted, false)
  const stopped = new Promise(resolve => signal.signal.addEventListener('abort', resolve, { once: true }))
  await Promise.all([stopped, assert.rejects(proc.abort(), /process exited/)])
  assert.equal(existsSync(path), false)
})

test('version probe tolerates slow cold starts beyond two seconds', { timeout: 8000 }, async t => {
  const root = fixture(t)
  const cmd = makePi(root, 'slow-pi', `setTimeout(() => console.log('1.10.0'), 2200)\n`)
  const result = await probeMcpInjectionSupport(cmd, root)
  assert.deepEqual(result, { injectable: true, version: '1.10.0' })
})

test('version probe timeout can be overridden and invalid values fall back', async t => {
  const root = fixture(t)
  const cmd = makePi(root, 'timeout-pi', `setTimeout(() => console.log('1.10.0'), 500)\n`)
  process.env.PI_ACP_VERSION_TIMEOUT_MS = '150'
  assert.deepEqual(await probeMcpInjectionSupport(cmd, root), { injectable: false, reason: 'version probe timed out' })
  process.env.PI_ACP_VERSION_TIMEOUT_MS = 'not-a-number'
  // Invalid override falls back to the 15s default instead of timing out early.
  const cmd2 = makePi(root, 'invalid-env-pi', `setTimeout(() => console.log('1.10.0'), 250)\n`)
  assert.deepEqual(await probeMcpInjectionSupport(cmd2, root), { injectable: true, version: '1.10.0' })
})

test('successful probes are cached and concurrent probes share one child process', async t => {
  const root = fixture(t)
  const counter = join(root, 'counter.log')
  const cmd = makePi(root, 'cached-pi', `
const fs = require('fs')
fs.appendFileSync(${JSON.stringify(counter)}, 'probe\\n')
setTimeout(() => console.log('1.10.0'), 150)
`)
  const results = await Promise.all(Array.from({ length: 4 }, () => probeMcpInjectionSupport(cmd, root)))
  assert.ok(results.every(result => result.injectable && result.version === '1.10.0'))
  assert.deepEqual(await probeMcpInjectionSupport(cmd, root), { injectable: true, version: '1.10.0' })
  assert.equal(readFileSync(counter, 'utf8').trim().split('\n').length, 1)
})

test('failed probes are not cached permanently', async t => {
  const root = fixture(t)
  const marker = join(root, 'failed-once')
  const cmd = makePi(root, 'retry-pi', `
const fs = require('fs')
if (!fs.existsSync(${JSON.stringify(marker)})) {
  fs.writeFileSync(${JSON.stringify(marker)}, '1')
  process.exit(2)
}
console.log('1.10.0')
`)
  assert.equal((await probeMcpInjectionSupport(cmd, root)).injectable, false)
  assert.deepEqual(await probeMcpInjectionSupport(cmd, root), { injectable: true, version: '1.10.0' })
})

test('strict mode throws instead of silently skipping client MCP servers', async t => {
  const root = fixture(t)
  const cmd = makePi(root, 'strict-pi', `setTimeout(() => console.log('1.10.0'), 500)\n`)
  process.env.PI_ACP_VERSION_TIMEOUT_MS = '100'
  process.env.PI_ACP_MCP_STRICT = '1'
  await assert.rejects(() => probeMcpInjectionSupport(cmd, root), (error: unknown) => {
    return error instanceof PiRpcSpawnError && /Could not verify pi version for MCP injection: version probe timed out/.test(error.message)
  })
})

test('degraded MCP plans surface an observable notice and do not claim servers were injected', async () => {
  const plan: McpInjectionPlanner = {
    descriptorPath: null,
    serverNames: ['ewe-subagent'],
    warnings: ['skipped 1 client MCP server(s): version probe failed (version probe timed out)'],
    degraded: true,
    cleanup: () => {}
  }
  const section = buildMcpStartupSection(plan)
  assert.match(section, /Skipped 1 client server\(s\): ewe-subagent/)
  assert.doesNotMatch(section, /Injected/)

  const conn = new FakeAcpClient()
  const session = new PiAcpSession({
    sessionId: 's1',
    cwd: process.cwd(),
    mcpServers: [],
    proc: new FakePiRpcProcess() as never,
    conn,
    mcpInjection: plan,
    clientCapabilities: { session: { notices: {} } }
  })
  session.emitMcpInjectionDegraded()
  await session.publishContextUsage()
  assert.deepEqual(
    conn.updates.map(item => item.update).filter(update => update.type === 'notice'),
    [{
      type: 'notice',
      severity: 'warning',
      title: 'MCP injection degraded (1 client server(s)): skipped 1 client MCP server(s): version probe failed (version probe timed out)'
    }]
  )
  session.dispose()
})
