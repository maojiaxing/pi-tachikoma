import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolvePiRoot } from '../support/harness.mts'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'pi acp plugin '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const ext = join(dir, 'extensions', 'acp.ts')
  const bundle = join(dir, 'dist/acp/server.mjs')
  mkdirSync(join(dir, 'extensions'))
  cpSync(join(root, 'extensions/acp.ts'), ext)
  cpSync(join(root, 'dist/acp'), join(dir, 'dist/acp'), { recursive: true })
  const env = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, HOME: dir, USERPROFILE: dir,
    PI_CODING_AGENT_DIR: join(dir, 'agent'), PI_OFFLINE: '1', PI_ACP_PI_COMMAND: join(dir, 'login stub') }
  const start = (...extraExtensions: string[]) => {
    const child = spawn(process.execPath, [join(resolvePiRoot(), 'dist/cli.js'), '--mode', 'rpc', '--acp',
      ...extraExtensions.flatMap(path => ['-e', path]), '-e', ext], { cwd: dir, env, timeout: 20000, killSignal: 'SIGKILL' })
    const closed = once(child, 'close')
    t.after(async () => { child.stdin.end(); await closed })
    let stderr = ''
    child.stderr.on('data', bytes => { stderr += bytes })
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    return { child, closed, lines, stderr: () => stderr }
  }
  return { dir, bundle, env, start }
}

for (const failure of ['missing', 'crash']) test('plugin reports service ' + failure + ' on stderr only', async t => {
  const f = fixture(t)
  if (failure === 'missing') rmSync(f.bundle)
  else writeFileSync(f.bundle, 'process.exit(42)')
  const run = f.start()
  assert.deepEqual(await run.closed, [failure === 'missing' ? 1 : 42, null])
  assert.match(run.stderr(), /ACP service exited/)
  assert.ok((await run.lines.next()).done)
})

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) test('parent-only ' + signal + ' releases the service', { skip: process.platform === 'win32' }, async t => {
  const f = fixture(t)
  writeFileSync(f.bundle, "process.on('disconnect', () => process.exit(0)); console.log(process.pid)")
  const run = f.start()
  const pid = Number((await run.lines.next()).value)
  assert.ok(Number.isSafeInteger(pid) && pid > 0)
  run.child.kill(signal)
  assert.deepEqual(await run.closed, [0, null], run.stderr())
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('v1 plugin login paths and earlier-extension stdout conflict', async t => {
  const f = fixture(t)
  const noisy = join(f.dir, 'noisy.ts')
  writeFileSync(noisy, "export default pi => pi.on('session_start', (_event, ctx) => ctx.ui.notify('fixture'))")
  for (const zed of [false, true]) {
    const run = f.start(...(zed ? [noisy] : []))
    run.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: 1, clientCapabilities: { auth: { terminal: true }, _meta: { 'terminal-auth': zed } }
    } }) + '\n')
    if (zed) assert.equal(JSON.parse((await run.lines.next()).value).type, 'extension_ui_request')
    const message = JSON.parse((await run.lines.next()).value)
    assert.equal(message.id, 1)
    assert.equal(message.result.agentInfo.version, '0.1.0')
    const methods = message.result.authMethods
    if (!zed) assert.deepEqual(methods, [])
    else {
      assert.equal(methods[0].type, undefined)
      const launch = methods[0]._meta['terminal-auth']
      assert.equal(launch.command, f.env.PI_ACP_PI_COMMAND)
      assert.deepEqual(launch.args, [])
      if (process.platform !== 'win32') {
        writeFileSync(f.env.PI_ACP_PI_COMMAND, '#!/bin/sh\ntest "$#" = 0 && echo interactive\n', { mode: 0o755 })
        assert.equal(execFileSync(launch.command, launch.args, { env: f.env, encoding: 'utf8', timeout: 5000 }), 'interactive\n')
      }
    }
    run.child.stdin.end()
    assert.deepEqual(await run.closed, [0, null], run.stderr())
  }
})
