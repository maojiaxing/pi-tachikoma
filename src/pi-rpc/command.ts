import { readFileSync, statSync } from 'node:fs'
import { platform } from 'node:os'
import { dirname, extname, resolve, sep } from 'node:path'

export function defaultPiCommand(): string {
  return platform() === 'win32' ? 'pi.cmd' : 'pi'
}

export function getPiCommand(override?: string): string {
  return override ?? defaultPiCommand()
}

// shortcut: only transparent Node shims are unwrapped; other launchers keep cross-spawn until explicitly supported.
export function resolveWindowsLauncher(cmd: string, cwd = process.cwd()): { command: string; args: string[] } | null {
  if (platform() !== 'win32') return null

  const env = (name: string) => process.env[Object.keys(process.env).find(key => key.toUpperCase() === name) ?? name]
  const dirs = /[\\/:]/.test(cmd) ? [''] : [cwd, ...(env('PATH') ?? '').split(';')]
  const extensions = extname(cmd) ? [''] : ['', ...(env('PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';')]
  let launcher: string | undefined
  for (const dir of dirs) {
    for (const extension of extensions) {
      const candidate = resolve(cwd, dir.replace(/^"(.*)"$/, '$1'), cmd + extension)
      try {
        if (statSync(candidate).isFile()) {
          launcher = candidate
          break
        }
      } catch {
        // Keep searching PATH when an entry is missing or inaccessible.
      }
    }
    if (launcher) break
  }
  if (!launcher || !/\.(cmd|bat)$/i.test(launcher)) return null

  try {
    const text = readFileSync(launcher, 'utf8')
    const match = /(?:^|[&|])\s*@?(?:"(?:%_prog%|[^"\r\n]*\bnode(?:\.exe)?)"|node(?:\.exe)?)\s+"([^"\r\n]+\.(?:c|m)?js)"\s+%\*\s*$/im.exec(text)
    if (!match) return null
    const script = match[1].replace(/%~dp0|%dp0%/gi, () => `${dirname(launcher!)}${sep}`).replace(/[\\/]/g, sep)
    const scriptPath = resolve(cwd, script)
    return statSync(scriptPath).isFile() ? { command: process.execPath, args: [scriptPath] } : null
  } catch {
    return null
  }
}

export function shouldUseShellForPiCommand(cmd: string): boolean {
  if (platform() !== 'win32') return false

  const normalized = cmd.trim().toLowerCase()
  return normalized.endsWith('.cmd') || normalized.endsWith('.bat')
}
