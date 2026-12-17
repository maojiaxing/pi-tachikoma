import test from 'node:test'
import assert from 'node:assert/strict'
import {
  customMessageUpdates,
  customPresentation,
  formatCustomText,
  registerCustomPresentation
} from '../../src/acp/core/translate/custom-messages.ts'

test('customPresentation: unlisted types default to a message labeled by the type', () => {
  assert.deepEqual(customPresentation('my-extension'), { channel: 'message', label: 'my-extension' })
})

test('customPresentation: registered types override the default', () => {
  registerCustomPresentation('test-bg-analysis', { channel: 'thought', label: 'background analysis' })
  assert.deepEqual(customPresentation('test-bg-analysis'), {
    channel: 'thought',
    label: 'background analysis'
  })
})

test('formatCustomText: label line followed by blockquoted content', () => {
  assert.equal(formatCustomText('my-extension', 'line one\nline two'), '> **my-extension**\n>\n> line one\n> line two')
})

test('customMessageUpdates: string content becomes one labeled message chunk', () => {
  const updates = customMessageUpdates({
    role: 'custom',
    customType: 'my-extension',
    content: 'hello from the extension',
    display: true
  })
  assert.equal(updates.length, 1)
  const update: any = updates[0]
  assert.equal(update.type, 'agent_message_chunk')
  assert.match(update.messageId, /^pi-custom:[0-9a-f-]{36}$/)
  assert.equal(update.content.type, 'text')
  assert.equal(update.content.text, '> **my-extension**\n>\n> hello from the extension')
  assert.deepEqual(update.content._meta, { customType: 'my-extension' })
})

test('customMessageUpdates: entry id becomes a stable messageId', () => {
  const updates = customMessageUpdates({
    role: 'custom',
    id: 'abc1',
    customType: 'my-extension',
    content: 'hello',
    display: true
  })
  assert.equal((updates[0] as any).messageId, 'pi-custom:abc1')
})

test('customMessageUpdates: array content keeps text and image blocks', () => {
  const updates = customMessageUpdates({
    role: 'custom',
    customType: 'my-extension',
    display: true,
    content: [
      { type: 'text', text: 'see this image' },
      { type: 'image', data: 'aGk=', mimeType: 'image/png' }
    ]
  })
  assert.equal(updates.length, 2)
  assert.equal((updates[0] as any).content.type, 'text')
  assert.equal((updates[1] as any).content.type, 'image')
  assert.equal((updates[1] as any).content.data, 'aGk=')
  assert.deepEqual((updates[1] as any).content._meta, { customType: 'my-extension' })
})

test('customMessageUpdates: thought channel routes to agent_thought_chunk', () => {
  registerCustomPresentation('test-thought-type', { channel: 'thought', label: 'thoughts' })
  const updates = customMessageUpdates({
    role: 'custom',
    id: 't1',
    customType: 'test-thought-type',
    content: 'quiet analysis',
    display: true
  })
  assert.equal(updates.length, 1)
  assert.equal((updates[0] as any).type, 'agent_thought_chunk')
  assert.equal((updates[0] as any).messageId, 'pi-custom:t1:thought')
})

test('customMessageUpdates: hidden channel suppresses output', () => {
  registerCustomPresentation('test-hidden-type', { channel: 'hidden', label: 'hidden' })
  assert.deepEqual(
    customMessageUpdates({ role: 'custom', customType: 'test-hidden-type', content: 'x', display: true }),
    []
  )
})

test('customMessageUpdates: skips non-custom roles, display:false, and empty content', () => {
  assert.deepEqual(customMessageUpdates({ role: 'assistant', content: 'x' }), [])
  assert.deepEqual(customMessageUpdates({ role: 'custom', customType: 't', content: 'x', display: false }), [])
  assert.deepEqual(customMessageUpdates({ role: 'custom', customType: 't', content: '   ' }), [])
  assert.deepEqual(customMessageUpdates({ role: 'custom', customType: 't', content: [] }), [])
  assert.deepEqual(customMessageUpdates('not an object'), [])
})
