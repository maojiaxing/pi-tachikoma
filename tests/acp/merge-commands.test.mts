import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeCommands } from '../../src/acp/core/builtin-commands.ts'

test('mergeCommands: preserves order and de-dupes (second argument wins)', () => {
  const a = { name: 'a', description: 'A' }
  const b = { name: 'b', description: 'B' }
  const c = { name: 'c', description: 'C' }
  assert.deepEqual(mergeCommands([a, b], [b, c]), [b, c, a])
})

test('mergeCommands: adapter built-ins keep their description on name conflicts', () => {
  const builtin = { name: 'model', description: 'adapter built-in description' }
  const native = { name: 'model', description: 'native command description' }
  const res = mergeCommands([native], [builtin])
  assert.deepEqual(res, [builtin])
})
