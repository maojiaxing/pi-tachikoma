import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { build } from 'esbuild'

const dest = 'dist/acp'
const mode = process.argv[2]
assert.ok(mode === '--write' || mode === '--check')
const { outputFiles } = await build({
  entryPoints: { server: 'src/acp/main.ts', 'mcp-bootstrap': 'src/acp/mcp-bootstrap.ts' },
  outdir: dest, outExtension: { '.js': '.mjs' }, write: false,
  bundle: true, platform: 'node', format: 'esm', target: 'node22',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
})
if (mode === '--write') {
  mkdirSync(dest, { recursive: true })
  for (const { path, contents } of outputFiles) writeFileSync(path, contents)
} else {
  for (const { path, contents } of outputFiles) assert.ok(readFileSync(path).equals(contents), 'stale: ' + path)
  const files = ['THIRD-PARTY-NOTICES.md', ...outputFiles.map(file => basename(file.path))].sort()
  assert.deepEqual(readdirSync(dest).sort(), files)
  const paths = files.map(file => dest + '/' + file)
  execFileSync('git', ['ls-files', '--error-unmatch', '--', ...paths])
  const [pack] = JSON.parse(execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--dry-run', '--ignore-scripts', '--json']))
  for (const path of [...paths, 'extensions/acp.ts']) assert.ok(pack.files.some(file => file.path === path), 'not packed: ' + path)
}
