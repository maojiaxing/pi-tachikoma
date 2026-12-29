import assert from 'node:assert/strict'
import test from 'node:test'
import { PiAcpSession, type PromptTurn } from '../../src/acp/core/session.ts'
import { FakeAcpClient, FakePiRpcProcess } from './helpers/fakes.mts'

function checkpoint(phase: string, extra: Record<string, unknown> = {}, state: Record<string, unknown> = {}) {
  return {
    type: 'entry_appended', entry: {
      type: 'custom', customType: 'pi-tachikoma:lonewolf-state',
      data: {
        enabled: true, phase: 'running', chainId: 'task-1234', chainIndex: 1, ...state,
        enhancement: { phase, sessionId: 's1', u1: 'u1', u1Timestamp: 17, ...extra }
      }
    }
  }
}

const settled = { type: 'agent_settled', aborted: false }

function fixture() {
  const proc = new FakePiRpcProcess()
  const session = new PiAcpSession({ sessionId: 's1', cwd: process.cwd(), mcpServers: [], proc, conn: new FakeAcpClient() })
  const turn: PromptTurn = { prompt: [] }
  proc.sessionStats = { tokens: { total: 20, output: 5 } }
  const result = session.prompt('task', [], undefined, undefined, turn)
  proc.emit({ type: 'message_end', message: { role: 'user', content: 'task', timestamp: 17 } })
  proc.emit(checkpoint('enhancing'))
  return { proc, session, turn, result }
}

test('ACP holds the queue across enhancement and counts usage of both runs once', async t => {
  const { proc, session, turn, result } = fixture()
  t.after(() => session.dispose())
  const next = session.prompt('task')
  proc.emit(checkpoint('submitting'))
  proc.emit(settled)
  proc.emit(checkpoint('executing', { u2: 'u2' }, { chainId: 'other' }))
  proc.emit(checkpoint('cancelled', { sessionId: 'other' }))
  proc.emit(checkpoint('submission_unconfirmed', { u1: 'other' }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(proc.prompts.length, 1)
  proc.emit({ type: 'agent_start' })
  proc.emit(checkpoint('executing', { u2: 'u2' }))
  proc.emit(checkpoint('enhancing'))
  proc.emit(checkpoint('submitting'))
  proc.sessionStats = { tokens: { total: 50, output: 15 } }
  proc.emit(settled)
  assert.equal(await result, 'end_turn')
  assert.deepEqual(turn.usage, { totalTokens: 30, inputTokens: 20, outputTokens: 10 })
  assert.equal(proc.prompts.length, 2)
  proc.emit({ type: 'message_end', message: { role: 'user', content: 'task', timestamp: 17 } })
  proc.emit(checkpoint('enhancing'))
  proc.emit(checkpoint('cancelled'))
  proc.emit(settled)
  assert.equal(await next, 'end_turn')
})

test('ACP rejects an unconfirmed submission after the first settlement without waiting for another', async t => {
  const { proc, session, result } = fixture()
  t.after(() => session.dispose())
  proc.emit(checkpoint('submitting'))
  proc.emit(settled)
  proc.emit(checkpoint('submission_unconfirmed'))
  await assert.rejects(result, /Lonewolf submission was not confirmed/)
})

test('ACP revokes the exact delayed submission on cancel', async t => {
  const { proc, session, result } = fixture()
  t.after(() => session.dispose())
  proc.emit(checkpoint('submitting'))
  proc.emit(settled)
  await session.cancel()
  assert.equal(proc.prompts[1]?.message, '/lonewolf cancel-submission task-1234 1 u1')
  assert.equal(proc.abortCount, 1)
  proc.emit(checkpoint('cancelled'))
  assert.equal(await result, 'cancelled')
})

test('handoff supersedes enhancement without waiting for U2', async t => {
  const { proc, session, result } = fixture()
  t.after(() => session.dispose())
  proc.emit(checkpoint('enhancing', {}, { phase: 'handoff_required' }))
  proc.emit(settled)
  assert.equal(await result, 'end_turn')
})

test('process exit ends an ACP prompt waiting for delivery', async () => {
  const { proc, result } = fixture()
  proc.emit(checkpoint('submitting'))
  proc.emit(settled)
  proc.emit({ type: 'pi_acp_process_error' })
  assert.equal(await result, 'error')
})

test('ACP tracks Chain #2 continuation planning checkpoints and revokes with matching chainIndex', async t => {
  const proc = new FakePiRpcProcess()
  const session = new PiAcpSession({ sessionId: 's1', cwd: process.cwd(), mcpServers: [], proc, conn: new FakeAcpClient() })
  t.after(() => session.dispose())
  const result = session.prompt('continuation kickoff')
  proc.emit({ type: 'message_end', message: { role: 'user', content: 'continuation kickoff', timestamp: 17 } })
  proc.emit(checkpoint('enhancing', {}, { chainIndex: 2 }))
  proc.emit(checkpoint('submitting', {}, { chainIndex: 2 }))
  proc.emit(settled)
  await session.cancel()
  assert.equal(proc.prompts[1]?.message, '/lonewolf cancel-submission task-1234 2 u1')
  assert.equal(proc.abortCount, 1)
  proc.emit(checkpoint('cancelled', {}, { chainIndex: 2 }))
  assert.equal(await result, 'cancelled')
})
