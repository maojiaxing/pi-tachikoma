import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { getModelCatalog, recordExactThinking } from '../../src/acp/core/catalog.ts'

test('session/options loads and caches the Pi CLI model table without a session process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-model-catalog-'))
  const command = join(dir, 'fake-pi')
  const countFile = join(dir, 'calls.txt')
  writeFileSync(
    command,
    `#!/usr/bin/env node
const fs = require("node:fs");
const count = Number(fs.existsSync(${JSON.stringify(countFile)}) ? fs.readFileSync(${JSON.stringify(countFile)}, "utf8") : "0") + 1;
fs.writeFileSync(${JSON.stringify(countFile)}, String(count));
console.log("provider  model  context  max-out  thinking  images");
console.log("test  reasoner  1000  100  yes  yes");
console.log("test  plain  1000  100  no  yes");
`
  )
  chmodSync(command, 0o755)
  const previous = process.env.PI_ACP_PI_COMMAND
  process.env.PI_ACP_PI_COMMAND = command
  try {
    const options = await getModelCatalog(dir)
    assert.deepEqual(options[0]?.options.map(option => option.value), ['test/reasoner', 'test/plain'])
    assert.notEqual(options[0]?.options[0]?.name, options[0]?.options[0]?.value)
    assert.deepEqual(options[1]?.options.map(option => option.value), ['off', 'minimal', 'low', 'medium', 'high'])

    // Non-default models must use their own static thinking levels instead of models[0].
    const plain = await getModelCatalog(dir, 'test/plain')
    assert.deepEqual(plain[1]?.options.map(option => option.value), ['off'])
    assert.equal(plain[1]?.currentValue, 'off')

    recordExactThinking(dir, 'test/reasoner', ['off', 'low', 'max'])
    const exact = await getModelCatalog(dir, 'test/reasoner')
    assert.deepEqual(exact[1]?.options.map(option => option.value), ['off', 'low', 'max'])
    assert.equal(exact[1]?.currentValue, 'off')
    assert.strictEqual(await getModelCatalog(dir), options)
    assert.equal(readFileSync(countFile, 'utf8'), '1')

    // Changing project settings invalidates the cached CLI catalog automatically.
    mkdirSync(join(dir, '.pi'), { recursive: true })
    writeFileSync(join(dir, '.pi', 'settings.json'), JSON.stringify({ enabledModels: ['test/plain'] }))
    const refreshed = await getModelCatalog(dir)
    assert.notStrictEqual(refreshed, options)
    assert.equal(readFileSync(countFile, 'utf8'), '2')
  } finally {
    if (previous === undefined) delete process.env.PI_ACP_PI_COMMAND
    else process.env.PI_ACP_PI_COMMAND = previous
    rmSync(dir, { recursive: true, force: true })
  }
})
