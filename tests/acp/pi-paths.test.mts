import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { getPiAcpDir, getPiAcpSessionMapPath, getPiAgentDir } from '../../src/acp/core/paths.ts'
import { getPiSessionsDir } from '../../src/acp/core/pi-sessions.ts'
import { getQuietStartup } from '../../src/acp/core/pi-settings.ts'
import { loadSlashCommands } from '../../src/acp/core/slash-commands.ts'
import { buildStartupInfo } from '../../src/acp/core/startup-info.ts'

test('getPiAgentDir defaults to home and expands tilde without resolving relative overrides', () => {
  const env = process.env
  const platform = process.platform
  process.env = { ...env }
  try {
    delete process.env.PI_CODING_AGENT_DIR
    assert.equal(getPiAgentDir(), join(homedir(), '.pi', 'agent'))
    for (const [value, expected] of [
      ['', join(homedir(), '.pi', 'agent')],
      ['~', homedir()],
      ['~/custom agent', join(homedir(), 'custom agent')],
      ['relative-agent', 'relative-agent'],
      ['~other/agent', '~other/agent'],
      [join(tmpdir(), 'absolute-agent'), join(tmpdir(), 'absolute-agent')]
    ]) {
      process.env.PI_CODING_AGENT_DIR = value
      assert.equal(getPiAgentDir(), expected)
    }
    Object.defineProperty(process, 'platform', { value: 'win32' })
    process.env.PI_CODING_AGENT_DIR = '~\\custom agent'
    assert.equal(getPiAgentDir(), join(homedir(), 'custom agent'))
  } finally {
    process.env = env
    Object.defineProperty(process, 'platform', { value: platform })
  }
})

test('settings, sessions, slash prompts and startup info all use the configured agent directory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-acp paths '))
  const agentDir = join(root, 'agent')
  for (const dir of ['skills', 'prompts', 'extensions']) mkdirSync(join(agentDir, dir), { recursive: true })
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ quietStartup: true, sessionDir: 'saved-sessions' }))
  writeFileSync(join(agentDir, 'skills', 'custom-skill.md'), 'Skill')
  writeFileSync(join(agentDir, 'prompts', 'custom-prompt.md'), 'Custom prompt')
  writeFileSync(join(agentDir, 'extensions', 'custom-extension.ts'), '')
  const env = process.env
  process.env = { ...env, PI_CODING_AGENT_DIR: agentDir, PI_ACP_PI_COMMAND: process.execPath }
  try {
    assert.equal(getQuietStartup(root), true)
    assert.equal(getPiSessionsDir(), join(agentDir, 'saved-sessions'))
    assert.equal(getPiAcpDir(), join(agentDir, 'acp'))
    assert.equal(getPiAcpSessionMapPath(), join(agentDir, 'acp', 'session-map.json'))
    assert.deepEqual(loadSlashCommands(root).map(command => command.name), ['custom-prompt'])
    const info = await buildStartupInfo({ cwd: root, fileCommands: [], updateNotice: null })
    assert.ok(info.includes(join(agentDir, 'skills', 'custom-skill.md')))
    assert.ok(info.includes('/custom-prompt'))
    assert.ok(info.includes(join(agentDir, 'extensions', 'custom-extension.ts')))
  } finally {
    process.env = env
    rmSync(root, { recursive: true, force: true })
  }
})
