import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultPiCommand, resolveWindowsLauncher, shouldUseShellForPiCommand } from '../../src/pi-rpc/command.ts'

test('resolveWindowsLauncher: resolves PATH/PATHEXT and Node shims without a shell', () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-acp shim '))
  const bin = join(root, 'bin with spaces')
  const script = join(bin, 'cli.cjs')
  mkdirSync(bin)
  writeFileSync(script, '')
  const originalPlatform = process.platform
  const originalEnv = process.env
  Object.defineProperty(process, 'platform', { value: 'win32' })
  process.env = { Path: `"${bin}"`, PATHEXT: '.EXE;.CMD;.BAT' }

  try {
    const expected = { command: process.execPath, args: [script] }
    const launcher = join(bin, 'pi.CMD')
    writeFileSync(launcher, '@echo off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" "%dp0%\\cli.cjs" %*\r\n')
    assert.deepEqual(resolveWindowsLauncher('pi', root), expected)
    assert.deepEqual(resolveWindowsLauncher(launcher, root), expected)
    assert.deepEqual(resolveWindowsLauncher(join('bin with spaces', 'pi.CMD'), root), expected)

    writeFileSync(launcher, '@node "%~dp0cli.cjs" %*\r\n')
    assert.deepEqual(resolveWindowsLauncher('pi', root), expected)
    writeFileSync(launcher, `"${process.execPath}" "${script}" %*\r\n`)
    assert.deepEqual(resolveWindowsLauncher('pi', root), expected)

    writeFileSync(join(bin, 'pi.EXE'), '')
    assert.equal(resolveWindowsLauncher('pi', root), null, 'must not skip an earlier executable for a later shim')
    rmSync(join(bin, 'pi.EXE'))
    writeFileSync(join(bin, 'pi.BAT'), 'node "%~dp0cli.cjs" %*\r\n')
    assert.deepEqual(resolveWindowsLauncher('pi.BAT', root), expected)

    for (const text of ['echo "cli.cjs"', 'node --require setup.cjs "%~dp0cli.cjs" %*', 'node "%dp0%missing.js" %*']) {
      writeFileSync(launcher, text)
      assert.equal(resolveWindowsLauncher('pi', root), null, text)
    }
    assert.equal(resolveWindowsLauncher('missing.cmd', root), null)
    Object.defineProperty(process, 'platform', { value: 'linux' })
    assert.equal(resolveWindowsLauncher(launcher, root), null)
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    process.env = originalEnv
    rmSync(root, { recursive: true, force: true })
  }
})

test('defaultPiCommand: uses pi.cmd on Windows and pi elsewhere', () => {
  const originalPlatform = process.platform

  try {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    assert.equal(defaultPiCommand(), 'pi.cmd')

    Object.defineProperty(process, 'platform', { value: 'darwin' })
    assert.equal(defaultPiCommand(), 'pi')
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  }
})

test('shouldUseShellForPiCommand: enables shell for Windows cmd launchers only', () => {
  const originalPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })

  try {
    assert.equal(shouldUseShellForPiCommand('pi.cmd'), true)
    assert.equal(shouldUseShellForPiCommand('C:\\Users\\me\\AppData\\Roaming\\npm\\pi.CMD'), true)
    assert.equal(shouldUseShellForPiCommand('pi.bat'), true)
    assert.equal(shouldUseShellForPiCommand('pi'), false)
    assert.equal(shouldUseShellForPiCommand('C:\\tools\\pi.exe'), false)
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  }
})

test('shouldUseShellForPiCommand: keeps shell disabled on non-Windows', () => {
  const originalPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'darwin' })

  try {
    assert.equal(shouldUseShellForPiCommand('pi.cmd'), false)
    assert.equal(shouldUseShellForPiCommand('pi'), false)
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  }
})
