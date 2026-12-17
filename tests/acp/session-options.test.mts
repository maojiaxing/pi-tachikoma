import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { getModelCatalog, recordExactThinking } from '../../src/acp/core/catalog.ts'

test('session/options loads and caches the Pi CLI model table without a session process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-model-catalog-'))
  const command = join(dir, 'fake-pi')
  writeFileSync(command, '#!/usr/bin/env node\nconsole.log("provider  model  context  max-out  thinking  images")\nconsole.log("test  reasoner  1000  100  yes  yes")\nconsole.log("test  plain  1000  100  no  yes")\n')
  chmodSync(command, 0o755)
  const previous = process.env.PI_ACP_PI_COMMAND
  process.env.PI_ACP_PI_COMMAND = command
  try {
    const options = await getModelCatalog(dir)
    assert.deepEqual(options[0]?.options.map(option => option.value), ['test/reasoner', 'test/plain'])
    assert.notEqual(options[0]?.options[0]?.name, options[0]?.options[0]?.value)
    assert.deepEqual(options[1]?.options.map(option => option.value), ['off', 'minimal', 'low', 'medium', 'high'])
    recordExactThinking(dir, 'test/reasoner', ['off', 'low', 'max'])
    const exact = await getModelCatalog(dir, 'test/reasoner')
    assert.deepEqual(exact[1]?.options.map(option => option.value), ['off', 'low', 'max'])
    assert.equal(exact[1]?.currentValue, 'off')
    assert.strictEqual(await getModelCatalog(dir), options)
  } finally {
    if (previous === undefined) delete process.env.PI_ACP_PI_COMMAND
    else process.env.PI_ACP_PI_COMMAND = previous
    rmSync(dir, { recursive: true, force: true })
  }
})
