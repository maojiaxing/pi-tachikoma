import test from 'node:test'
import assert from 'node:assert/strict'
import { PiRpcProcess } from '../../src/pi-rpc/process.ts'
import { FakePiRpcProcess } from './helpers/fakes.mts'
import { initializeV1 } from './helpers/initialize-v1.mts'

test('v1 advertises Zed terminal-auth metadata when negotiated', async t => {
  const { result } = await initializeV1(t, { _meta: { 'terminal-auth': true } })
  assert.equal(result.authMethods?.length, 1)
  const method = result.authMethods[0]!
  assert.equal(method.id, 'pi_terminal_login')
  const meta = method._meta?.['terminal-auth'] as { command: string; args: string[]; label: string }
  assert.equal(typeof meta.command, 'string')
  assert.deepEqual(meta.args, [])
  assert.equal(meta.label, 'Launch pi')
})

test('v1 does not append login flags to the plugin command', async t => {
  const { result } = await initializeV1(t, { auth: { terminal: true } })
  assert.deepEqual(result.authMethods, [])
})

test('v1 auth-required errors keep the negotiated terminal login method', async t => {
  const proc = new FakePiRpcProcess()
  proc.getAvailableModels = async () => { throw new Error('missing API key') }
  t.mock.method(PiRpcProcess, 'spawn', async () => proc)
  const { wire, result } = await initializeV1(t, { _meta: { 'terminal-auth': true } })
  const reply = await wire.request(2, 'session/new', { cwd: process.cwd(), mcpServers: [] })
  const error = reply.error as { code: number; data: { authMethods: unknown[] } }
  assert.equal(error.code, -32000)
  assert.deepEqual(error.data.authMethods, result.authMethods)
})

test('v1 does not advertise unnegotiated terminal authentication', async t => {
  for (const capabilities of [undefined, { auth: { terminal: false }, _meta: { 'terminal-auth': false } }]) {
    const { result } = await initializeV1(t, capabilities)
    assert.deepEqual(result.authMethods, [])
  }
})
