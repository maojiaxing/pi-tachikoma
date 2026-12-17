import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PiRpcProcess } from '../../src/pi-rpc/process.ts'
import { FakePiRpcProcess } from './helpers/fakes.mts'
import { startWire } from './helpers/wire.mts'

for (const version of [1, 2]) {
  test(`v${version}: session/new preserves a streaming prompt in another session`, { timeout: 10000 }, async t => {
    const cwd = mkdtempSync(join(tmpdir(), 'tachikoma-acp-parallel-'))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    const wire = await startWire()
    t.after(() => wire.server.dispose())
    const first = new FakePiRpcProcess(), second = new FakePiRpcProcess()
    const procs = [first, second]
    t.mock.method(PiRpcProcess, 'spawn', async () => { assert.ok(procs.length); return procs.shift()! })
    const started = [first, second].map(proc => new Promise<void>(resolve => {
      const prompt = proc.prompt.bind(proc)
      t.mock.method(proc, 'prompt', (...args: Parameters<typeof prompt>) => { resolve(); return prompt(...args) })
    }))
    const init = await wire.request(1, 'initialize', version === 1 ? { protocolVersion: 1 } : {
      protocolVersion: 2, info: { name: 'parallel-test', version: '1' }
    })
    assert.equal((init.result as { protocolVersion: number }).protocolVersion, version)
    const open = async (id: number) => {
      const response = await wire.request(id, 'session/new', { cwd, ...(version === 1 ? { mcpServers: [] } : {}) })
      assert.equal(response.error, undefined)
      const { sessionId, configOptions } = response.result as { sessionId: string; configOptions: Record<string, unknown>[] }
      assert.ok(configOptions.some(option => option[version === 1 ? 'id' : 'configId'] === 'model'))
      const legacyKey = version === 1 ? 'configId' : 'id'
      assert.ok(configOptions.every(option => !(legacyKey in option)))
      return sessionId
    }
    const prompt = (id: number, sessionId: string, text: string) => wire.send({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text }] } })
    const sessionA = await open(2)
    const setConfig = (id: number, configId: string) => wire.request(id, 'session/set_config_option', {
      sessionId: sessionA, configId, value: 'medium', ...(version === 2 ? { type: 'id' } : {})
    })
    const rejected = await setConfig(6, 'unknown')
    assert.equal((rejected.error as { code: number }).code, -32602)
    const changed = await setConfig(7, 'thought_level')
    assert.equal(changed.error, undefined)
    const { configOptions } = changed.result as { configOptions: Record<string, unknown>[] }
    assert.ok(configOptions.some(opt => opt[version === 1 ? 'id' : 'configId'] === 'thought_level'))
    const updates = wire.received.map(m => (m.params as { update?: Record<string, unknown> } | undefined)?.update)
    assert.deepEqual(updates.find(u => u?.sessionUpdate === 'config_option_update')?.configOptions, configOptions)
    await prompt(3, sessionA, 'first')
    await started[0]
    const sessionB = await open(4)
    assert.notEqual(sessionA, sessionB)
    await prompt(5, sessionB, 'second')
    await started[1]
    assert.equal(first.disposeCount, 0)
    assert.deepEqual(first.prompts.map(p => p.message), ['first'])
    assert.deepEqual(second.prompts.map(p => p.message), ['second'])
    first.emit({ type: 'tool_execution_start', toolCallId: 'bash-1', toolName: 'bash', args: { command: 'pwd' } })
    first.emit({ type: 'tool_execution_end', toolCallId: 'bash-1', result: { stdout: 'hello\n', exitCode: 0 } })
    first.emit({ type: 'agent_settled' })
    second.emit({ type: 'agent_settled' })
    const isPromptResponse = (message: Record<string, unknown>) => message.id === 3 || message.id === 5
    const responses = [await wire.waitFor(isPromptResponse), await wire.waitFor(isPromptResponse)]
    assert.deepEqual(new Set(responses.map(r => r.id)), new Set([3, 5]))
    for (const response of responses) {
      const sessionId = response.id === 3 ? sessionA : sessionB
      const updates = wire.received.filter(m => m.method === 'session/update')
        .map(m => m.params as { sessionId: string; update: Record<string, unknown> })
        .filter(p => p.sessionId === sessionId).map(p => p.update)
      assert.ok(updates.length)
      const echo = updates.find(u => u.sessionUpdate === 'user_message')
      if (sessionId === sessionA) {
        const output = updates.find(u => u.sessionUpdate === 'terminal_output_chunk')
        if (version === 2) {
          assert.equal(output?.terminalId, 'bash-1')
          assert.equal(output?.data, Buffer.from('hello\n').toString('base64'))
        } else {
          assert.equal(output, undefined)
          const end = updates.find(u => u.toolCallId === 'bash-1' && u.status === 'completed')
          assert.deepEqual(end?._meta, {
            terminal_output: { terminal_id: 'bash-1', data: 'hello\n' },
            terminal_exit: { terminal_id: 'bash-1', exit_code: 0, signal: null }
          })
        }
      }
      if (version === 1) {
        assert.equal(echo, undefined)
        assert.deepEqual(response.result, { stopReason: 'end_turn' })
      } else {
        assert.ok(echo && typeof echo.messageId === 'string')
        assert.deepEqual(response.result, { messageId: echo.messageId })
      }
    }
  })
}
