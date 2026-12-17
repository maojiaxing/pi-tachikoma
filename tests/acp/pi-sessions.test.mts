import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs, { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { findPiSession, findPiSessionFile, listPiSessions } from '../../src/acp/core/pi-sessions.ts'
import { PiAcpAgent } from '../../src/acp/core/agent.ts'
import { FakeAcpClient } from './helpers/fakes.mts'

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'pi-acp-discovery-'))
  const previous = process.env.PI_CODING_AGENT_DIR
  process.env.PI_CODING_AGENT_DIR = root
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previous
    rmSync(root, { recursive: true, force: true })
  })
  const write = (path: string, id: string, cwd = root) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ type: 'session', id, cwd }) + '\n')
    return path
  }
  return { root, sessions: join(root, 'sessions'), write }
}

test('session/list and ID lookup exclude nested path segments, not similarly named projects', async t => {
  const { root, sessions, write } = fixture(t)
  const main = write(join(sessions, 'my-subagents-project', 'main.jsonl'), 'main')
  write(join(sessions, 'my-workflows-project', 'other.jsonl'), 'other')
  write(join(sessions, 'my-worktree-sessions-project', 'third.jsonl'), 'third')
  for (const name of ['subagents', 'workflows', 'worktree-sessions']) {
    write(join(sessions, 'my-subagents-project', name, 'owner', 'nested.jsonl'), name)
    write(join(sessions, name, 'direct.jsonl'), `direct-${name}`)
  }
  write(join(sessions, 'invalid.jsonl'), '../invalid')
  const agent = new PiAcpAgent(new FakeAcpClient())
  const listed = await agent.listSessions({ cwd: root })
  assert.deepEqual(listed.sessions.map(item => item.sessionId).sort(), ['main', 'other', 'third'])
  assert.equal(findPiSessionFile('main'), main)
  for (const name of ['subagents', 'workflows', 'worktree-sessions']) {
    assert.equal(findPiSession(name), null)
    assert.equal(findPiSession(`direct-${name}`), null)
  }
})

test('cached lookup avoids rescanning, refreshes metadata and rejects invalid IDs without IO', t => {
  const { sessions, write } = fixture(t)
  const file = write(join(sessions, 'project', 'main.jsonl'), 'cached')
  const scan = t.mock.method(fs, 'readdirSync')
  syncBuiltinESMExports()
  t.after(() => { scan.mock.restore(); syncBuiltinESMExports() })
  assert.equal(findPiSession('cached')?.sessionFile, file)
  const scans = scan.mock.callCount()
  assert.ok(scans > 0)
  appendFileSync(file, JSON.stringify({ type: 'session_info', name: 'Updated title' }) + '\n')
  assert.equal(findPiSession('cached')?.title, 'Updated title')
  assert.equal(scan.mock.callCount(), scans)
  for (const id of ['', '../cached', 'a/b', 'a\\b', '..', 'a\0b', 'C:cached']) assert.equal(findPiSession(id), null)
  assert.equal(scan.mock.callCount(), scans)

  const moved = join(sessions, 'moved.jsonl')
  renameSync(file, moved)
  assert.equal(findPiSessionFile('cached'), moved)
  assert.ok(scan.mock.callCount() > scans)
  write(moved, 'replacement')
  assert.equal(findPiSession('cached'), null, 'a replaced header cannot reuse the cached identity')
  assert.equal(findPiSessionFile('replacement'), moved)
})

test('cache follows agent directory and sessionDir settings changes without crossing roots', t => {
  const { root, sessions, write } = fixture(t)
  const first = write(join(sessions, 'first.jsonl'), 'same-id')
  assert.equal(findPiSessionFile('same-id'), first)
  const custom = join(root, 'custom-sessions')
  const second = write(join(custom, 'second.jsonl'), 'same-id')
  writeFileSync(join(root, 'settings.json'), JSON.stringify({ sessionDir: custom }))
  assert.equal(findPiSessionFile('same-id'), second)
  writeFileSync(join(root, 'settings.json'), JSON.stringify({ sessionDir: 'sessions' }))
  assert.equal(findPiSessionFile('same-id'), first)
  process.env.PI_CODING_AGENT_DIR = join(root, 'different-agent')
  assert.equal(findPiSession('same-id'), null)
  const third = write(join(root, 'different-agent', 'sessions', 'third.jsonl'), 'same-id')
  assert.equal(findPiSessionFile('same-id'), third, 'misses are not cached forever')
})

test('discovery and cached paths never traverse symlinked child directories', { skip: process.platform === 'win32' }, t => {
  const { root, sessions, write } = fixture(t)
  const directory = join(sessions, 'project')
  const file = write(join(directory, 'main.jsonl'), 'cached-link')
  assert.equal(findPiSessionFile('cached-link'), file)
  const outside = join(root, 'outside')
  renameSync(directory, outside)
  symlinkSync(outside, directory, 'dir')
  assert.equal(findPiSession('cached-link'), null)
  symlinkSync(join(outside, 'main.jsonl'), join(sessions, 'linked.jsonl'))
  assert.deepEqual(listPiSessions(), [])
})
