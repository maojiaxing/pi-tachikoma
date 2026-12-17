import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { PiAcpAgent } from '../../src/acp/core/agent.ts'
import { SessionManager } from '../../src/acp/core/session-manager.ts'
import { SessionStore } from '../../src/acp/core/session-store.ts'
import { PiRpcProcess } from '../../src/pi-rpc/process.ts'
import { FakeAcpClient, FakePiRpcProcess } from './helpers/fakes.mts'

test('SessionStore serializes concurrent writes across two processes without dropping entries', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-acp-store-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mapPath = join(dir, 'session-map.json')
  const storeUrl = pathToFileURL(join(process.cwd(), 'src/acp/core/session-store.ts')).href
  const script = `
    import { SessionStore } from ${JSON.stringify(storeUrl)};
    const [mapPath, prefix] = process.argv.slice(1);
    const store = new SessionStore(mapPath);
    for (let i = 0; i < 15; i++) {
      store.upsert({ sessionId: prefix + '-' + i, cwd: '/tmp', sessionFile: '/tmp/' + prefix + '-' + i + '.jsonl' });
    }
  `
  const runWriter = (prefix: string) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script, mapPath, prefix], {
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let stderr = ''
    child.stderr.on('data', chunk => { stderr += chunk })
    return once(child, 'close').then(([code]) => {
      assert.equal(code, 0, `${prefix} writer failed: ${stderr}`)
    })
  }

  await Promise.all([runWriter('win-a'), runWriter('win-b')])

  const store = new SessionStore(mapPath)
  for (const prefix of ['win-a', 'win-b']) {
    for (let i = 0; i < 15; i++) {
      assert.equal(store.get(`${prefix}-${i}`)?.sessionId, `${prefix}-${i}`)
    }
  }
})

test('SessionManager.create disposes the spawned Pi process when session persistence fails', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-acp-create-fail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const proc = new FakePiRpcProcess()
  proc.getState = async () => ({ sessionId: 'sess-fail', sessionFile: join(dir, 'sess-fail.jsonl') })
  t.mock.method(PiRpcProcess, 'spawn', async () => proc as unknown as PiRpcProcess)

  const manager = new SessionManager()
  const store = (manager as unknown as { store: SessionStore }).store
  t.mock.method(store, 'upsert', () => { throw Object.assign(new Error('read-only'), { code: 'EROFS' }) })

  await assert.rejects(
    manager.create({ cwd: dir, mcpServers: [], conn: new FakeAcpClient() }),
    { code: 'EROFS' }
  )
  assert.equal(proc.disposeCount, 1)
  assert.equal(manager.maybeGet('sess-fail'), undefined)
})

test('opening or loading another session keeps an idle session and its MCP tools alive', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-acp-keep-idle-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fileA = join(dir, 'a.jsonl')
  const fileB = join(dir, 'b.jsonl')
  writeFileSync(fileA, JSON.stringify({ type: 'session', id: 'sess-a', cwd: dir }) + '\n')
  writeFileSync(fileB, JSON.stringify({ type: 'session', id: 'sess-b', cwd: dir }) + '\n')

  const procA = new FakePiRpcProcess()
  procA.getState = async () => ({ sessionId: 'sess-a', sessionFile: fileA, thinkingLevel: 'medium', model: { provider: 'p', id: 'm' } })
  const procB = new FakePiRpcProcess()
  procB.getState = async () => ({ sessionId: 'sess-b', sessionFile: fileB, thinkingLevel: 'medium', model: { provider: 'p', id: 'm' } })
  const procBReload = new FakePiRpcProcess()
  procBReload.getState = async () => ({ sessionId: 'sess-b', sessionFile: fileB, thinkingLevel: 'medium', model: { provider: 'p', id: 'm' } })
  const procs = [procA, procB, procBReload]
  t.mock.method(PiRpcProcess, 'spawn', async () => procs.shift()! as unknown as PiRpcProcess)

  const store = new SessionStore(join(dir, 'map.json'))
  const agent = new PiAcpAgent(new FakeAcpClient())
  Object.defineProperty(agent, 'store', { value: store })
  Object.defineProperty(agent.sessions, 'store', { value: store })
  t.after(() => agent.dispose())

  const a = await agent.newSession({ cwd: dir, mcpServers: [{ name: 'tools', command: 'echo', args: [], env: [] }] })
  assert.equal(a.sessionId, 'sess-a')
  const b = await agent.newSession({ cwd: dir, mcpServers: [] })
  assert.equal(b.sessionId, 'sess-b')
  assert.equal(procA.disposeCount, 0)

  await agent.loadSession({ sessionId: 'sess-b', cwd: dir, mcpServers: [] })
  assert.equal(procA.disposeCount, 0)
  assert.deepEqual(agent.sessions.maybeGet('sess-a')?.mcpServers.map(s => s.name), ['tools'])

  const promptPromise = agent.prompt({ sessionId: 'sess-a', prompt: [{ type: 'text', text: 'still here' }] })
  await new Promise(resolve => setImmediate(resolve))
  procA.emit({ type: 'agent_settled' })
  assert.equal((await promptPromise).stopReason, 'end_turn')
  assert.deepEqual(procA.prompts.map(p => p.message), ['still here'])
  assert.equal(procs.length, 0)
})

test('forkSession reads session configuration once after applying initial options', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-acp-fork-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const parentFile = join(dir, 'parent.jsonl')
  const forkFile = join(dir, 'fork.jsonl')
  writeFileSync(parentFile, JSON.stringify({ type: 'session', id: 'parent', cwd: dir }) + '\n')
  writeFileSync(forkFile, JSON.stringify({ type: 'session', id: 'forked', cwd: dir }) + '\n')

  let modelReads = 0
  let thinkingReads = 0
  const forkProc = new FakePiRpcProcess()
  forkProc.getState = async () => ({ sessionId: 'forked', sessionFile: forkFile, thinkingLevel: 'medium', model: { provider: 'p', id: 'm' } })
  forkProc.getAvailableModels = async () => { modelReads++; return { models: [{ provider: 'p', id: 'm', name: 'M' }] } }
  forkProc.getAvailableThinkingLevels = async () => { thinkingReads++; return ['low', 'medium', 'high'] }
  t.mock.method(PiRpcProcess, 'spawn', async () => forkProc as unknown as PiRpcProcess)

  const store = new SessionStore(join(dir, 'map.json'))
  store.upsert({ sessionId: 'parent', cwd: dir, sessionFile: parentFile })
  const agent = new PiAcpAgent(new FakeAcpClient())
  Object.defineProperty(agent, 'store', { value: store })
  t.after(() => agent.dispose())

  const forked = await agent.forkSession({ sessionId: 'parent', cwd: dir, mcpServers: [] })
  assert.equal(forked.sessionId, 'forked')
  assert.equal(modelReads, 1)
  assert.equal(thinkingReads, 1)
})
