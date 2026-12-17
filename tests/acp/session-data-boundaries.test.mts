import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PiAcpAgent } from '../../src/acp/core/agent.ts'
import { SessionStore } from '../../src/acp/core/session-store.ts'
import { PiRpcProcess } from '../../src/pi-rpc/process.ts'
import { FakeAcpClient } from './helpers/fakes.mts'

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'pi-acp-delete-boundary-'))
  const previous = process.env.PI_CODING_AGENT_DIR
  process.env.PI_CODING_AGENT_DIR = root
  const directory = join(root, 'sessions', 'project')
  const write = (path: string, content: string) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    return path
  }
  const session = (path: string, id: string, parentSession?: string) => write(path, JSON.stringify({ type: 'session', id, cwd: root, parentSession }) + '\n')
  const file = session(join(directory, 'parent.jsonl'), 'parent')
  const store = new SessionStore(join(root, 'map.json'))
  const agent = new PiAcpAgent(new FakeAcpClient())
  Object.defineProperty(agent, 'store', { value: store })
  t.after(() => {
    agent.dispose()
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previous
    rmSync(root, { recursive: true, force: true })
  })
  return { root, directory, file, store, agent, write, session }
}

test('delete cleans only the parent artifacts using the Pi header ID, not the ACP alias', async t => {
  const { directory, file, store, agent, write, session } = fixture(t)
  store.upsert({ sessionId: 'acp-alias', cwd: directory, sessionFile: file })
  const removed = [
    write(join(directory, 'subagents', 'parent', 'agent-abcd1234.meta.json'), '{}'),
    write(join(directory, 'subagents', 'parent', 'agent-abcd1234.output.md'), 'output'),
    session(join(directory, 'subagents', 'parent', 'session.jsonl'), 'agent-child'),
    write(join(directory, 'workflows', 'parent', 'run-1', 'agents', 'agent-abcd1234.meta.json'), '{}'),
    session(join(directory, 'worktree-sessions', 'clone.jsonl'), 'clone', file)
  ]
  const kept = [
    write(join(directory, 'subagents', 'other', 'output.md'), 'keep'),
    write(join(directory, 'subagents', 'acp-alias', 'output.md'), 'alias is not the Pi ID'),
    write(join(directory, 'workflows', 'other', 'output.md'), 'keep'),
    session(join(directory, 'other.jsonl'), 'other'),
    session(join(directory, 'worktree-sessions', 'other-clone.jsonl'), 'other-clone', join(directory, 'other.jsonl')),
    session(join(directory, 'worktree-sessions', 'unrelated.jsonl'), 'unrelated'),
    write(join(directory, 'worktree-sessions', 'broken.jsonl'), '{broken json'),
    write(join(directory, 'worktree-sessions', 'not-header.jsonl'), JSON.stringify({ type: 'message', parentSession: file })),
    write(join(directory, 'worktree-sessions', 'notes.md'), 'keep')
  ]
  assert.deepEqual(await agent.deleteSession({ sessionId: 'acp-alias' }), {})
  for (const path of [file, ...removed, join(directory, 'subagents', 'parent'), join(directory, 'workflows', 'parent')]) assert.equal(existsSync(path), false, path)
  for (const path of kept) assert.equal(existsSync(path), true, path)
  assert.equal(store.get('acp-alias'), null)
  assert.deepEqual(await agent.deleteSession({ sessionId: 'acp-alias' }), {})
})

test('delete rejects child IDs with or without stored mappings, leaving processes and files untouched', async t => {
  const { root, directory, file, agent, store, session } = fixture(t)
  const close = t.mock.method(agent.sessions, 'close')
  for (const name of ['subagents', 'workflows', 'worktree-sessions']) {
    const child = session(join(directory, name, 'owner', 'child.jsonl'), name, file)
    await assert.rejects(agent.deleteSession({ sessionId: name }), { code: -32002 })
    store.upsert({ sessionId: `alias-${name}`, cwd: root, sessionFile: child })
    await assert.rejects(agent.deleteSession({ sessionId: `alias-${name}` }), { code: -32002 })
    assert.equal(existsSync(child), true)
    assert.ok(store.get(`alias-${name}`))
  }
  assert.equal(close.mock.callCount(), 0)
  assert.equal(existsSync(file), true)
})

test('invalid IDs cannot reach persistence or spawn; stored child mappings cannot bypass restore filtering', async t => {
  const { root, directory, file, agent, store, session } = fixture(t)
  const spawn = t.mock.method(PiRpcProcess, 'spawn', async () => { throw new Error('Must not spawn') })
  const get = t.mock.method(store, 'get')
  const invalid = ['../parent', 'a/b', 'a\\b', '', 'parent\0other']
  for (const sessionId of invalid) {
    await assert.rejects(agent.deleteSession({ sessionId }), { code: -32602 })
    await assert.rejects(agent.resumeSession({ sessionId, cwd: root }), { code: -32602 })
    await assert.rejects(agent.forkSession({ sessionId, cwd: root }), { code: -32602 })
  }
  assert.equal(get.mock.callCount(), 0)
  const child = session(join(directory, 'subagents', 'parent', 'child.jsonl'), 'child', file)
  store.upsert({ sessionId: 'child-alias', cwd: root, sessionFile: child })
  await assert.rejects(agent.resumeSession({ sessionId: 'child-alias', cwd: root }), { code: -32002 })
  await assert.rejects(agent.forkSession({ sessionId: 'child-alias', cwd: root }), { code: -32002 })
  assert.equal(spawn.mock.callCount(), 0)
  assert.equal(existsSync(file), true)
})

test('cleanup failure keeps the discovered parent so delete can be retried without a stored mapping', async t => {
  const { directory, file, agent, write } = fixture(t)
  const obstruction = write(join(directory, 'workflows'), 'not a directory')
  await assert.rejects(agent.deleteSession({ sessionId: 'parent' }), { code: -32603 })
  assert.equal(existsSync(file), true)
  rmSync(obstruction)
  const output = write(join(directory, 'workflows', 'parent', 'run', 'output.md'), 'output')
  assert.deepEqual(await agent.deleteSession({ sessionId: 'parent' }), {})
  assert.equal(existsSync(file), false)
  assert.equal(existsSync(output), false)
})

test('missing parent files still clean known artifact directories idempotently', async t => {
  const { directory, file, store, agent, write } = fixture(t)
  store.upsert({ sessionId: 'parent', cwd: directory, sessionFile: file })
  rmSync(file)
  const output = write(join(directory, 'subagents', 'parent', 'output.md'), 'output')
  await agent.deleteSession({ sessionId: 'parent' })
  assert.equal(existsSync(output), false)
  assert.equal(store.get('parent'), null)
})

test('stored mappings through symlinked managed ancestors cannot restore or delete external sessions', { skip: process.platform === 'win32' }, async t => {
  const { root, directory, file, store, agent, write, session } = fixture(t)
  const external = join(root, 'custom')
  const externalFile = session(join(external, 'external.jsonl'), 'external')
  const output = write(join(external, 'subagents', 'external', 'output.md'), 'keep')
  const linked = join(directory, 'linked')
  symlinkSync(external, linked, 'dir')
  store.upsert({ sessionId: 'linked', cwd: root, sessionFile: join(linked, 'external.jsonl') })
  await assert.rejects(agent.resumeSession({ sessionId: 'linked', cwd: root }), { code: -32002 })
  await assert.rejects(agent.deleteSession({ sessionId: 'linked' }), { code: -32603 })
  assert.equal(existsSync(externalFile), true)
  assert.equal(readFileSync(output, 'utf8'), 'keep')
  assert.ok(store.get('linked'))
  assert.equal(existsSync(file), true)

  store.upsert({ sessionId: 'custom', cwd: root, sessionFile: externalFile })
  await agent.deleteSession({ sessionId: 'custom' })
  assert.equal(existsSync(externalFile), false, 'explicit custom paths outside the managed root remain supported')
  assert.equal(existsSync(output), false)
})

test('artifact and session symlinks never cause deletion outside the owned subtree', { skip: process.platform === 'win32' }, async t => {
  const { root, directory, file, store, agent, write, session } = fixture(t)
  store.upsert({ sessionId: 'parent', cwd: directory, sessionFile: file })
  const external = write(join(root, 'external', 'parent', 'output.md'), 'keep')
  symlinkSync(join(root, 'external'), join(directory, 'subagents'), 'dir')
  await assert.rejects(agent.deleteSession({ sessionId: 'parent' }), { code: -32603 })
  assert.equal(readFileSync(external, 'utf8'), 'keep')
  assert.equal(existsSync(file), true)
  assert.ok(store.get('parent'))
  rmSync(join(directory, 'subagents'))

  const child = session(join(directory, 'workflows', 'parent', 'run', 'child.jsonl'), 'child')
  const alias = join(directory, 'child-alias.jsonl')
  symlinkSync(child, alias)
  store.upsert({ sessionId: 'child-alias', cwd: root, sessionFile: alias })
  await assert.rejects(agent.deleteSession({ sessionId: 'child-alias' }), { code: -32002 })
  assert.equal(existsSync(child), true)
  rmSync(alias)

  mkdirSync(join(directory, 'subagents'))
  symlinkSync(join(root, 'external', 'parent'), join(directory, 'subagents', 'parent'), 'dir')
  const clones = join(directory, 'worktree-sessions')
  mkdirSync(clones)
  const externalClone = session(join(root, 'external', 'clone.jsonl'), 'clone', file)
  symlinkSync(externalClone, join(clones, 'linked.jsonl'))
  await agent.deleteSession({ sessionId: 'parent' })
  assert.equal(readFileSync(external, 'utf8'), 'keep')
  assert.equal(existsSync(externalClone), true)
  assert.equal(existsSync(file), false)
})
