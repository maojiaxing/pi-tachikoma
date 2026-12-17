import test from 'node:test'
import assert from 'node:assert/strict'
import { getEditOldTexts, toToolCallLocations, findUniqueLineNumber } from '../../src/acp/core/translate/tool-events.ts'

test('getEditOldTexts collects oldText plus parsed edits, deduped', () => {
  assert.deepEqual(getEditOldTexts({ oldText: 'a' }), ['a'])
  assert.deepEqual(getEditOldTexts({ edits: [{ oldText: 'a' }, { oldText: 'a' }, { newText: 'x' }, null] }), ['a'])
  // pi can deliver edits as a JSON string
  assert.deepEqual(getEditOldTexts({ edits: JSON.stringify([{ oldText: 'b' }]) }), ['b'])
  assert.deepEqual(getEditOldTexts({ edits: 'not json' }), [])
  assert.deepEqual(getEditOldTexts(undefined), [])
})

test('toToolCallLocations resolves relative paths against cwd and keeps line only when given', () => {
  assert.deepEqual(toToolCallLocations({ path: 'src/a.ts' }, '/w', 3), [{ path: '/w/src/a.ts', line: 3 }])
  assert.deepEqual(toToolCallLocations({ file_path: '/abs/a.ts' }, '/w'), [{ path: '/abs/a.ts' }])
  assert.equal(toToolCallLocations({ command: 'ls' }, '/w'), undefined)
})

test('findUniqueLineNumber matches only unambiguous needles', () => {
  const text = 'one\ntwo\nthree\ntwo'
  assert.equal(findUniqueLineNumber(text, 'three'), 3)
  assert.equal(findUniqueLineNumber(text, 'two'), undefined)
  assert.equal(findUniqueLineNumber(text, 'missing'), undefined)
  assert.equal(findUniqueLineNumber(text, ''), undefined)
})
