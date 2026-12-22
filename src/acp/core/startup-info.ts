import type { ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, basename } from 'node:path'
import crossSpawn from 'cross-spawn'
import type { McpInjectionPlanner } from './mcp-descriptor.ts'
import { getPiAgentDir } from './paths.ts'
import { getPiCommand, resolveWindowsLauncher } from '../../pi-rpc/command.ts'
import { getPiChildEnv } from '../../pi-rpc/environment.ts'
import type { FileSlashCommand } from './slash-commands.ts'

/** Async capture of a short-lived command; resolves null on spawn failure. */
function runCapture(
  cmd: string,
  args: string[],
  timeoutMs?: number
): Promise<{ stdout: string; stderr: string } | null> {
  return new Promise(resolve => {
    let child: ChildProcess
    try {
      const launcher = resolveWindowsLauncher(cmd)
      child = crossSpawn(launcher?.command ?? cmd, [...(launcher?.args ?? []), ...args], {
        timeout: timeoutMs,
        windowsHide: true,
        env: getPiChildEnv()
      })
    } catch {
      resolve(null)
      return
    }
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk
    })
    child.on('error', () => resolve(null))
    child.on('close', () => resolve({ stdout, stderr }))
  })
}

// Cached per process: the installed pi version and the npm registry check never
// change while we run, and the registry lookup must not run on every session/new.
let installedPiVersion: Promise<string | null> | null = null
let latestPiVersion: Promise<string | null> | null = null

function getInstalledPiVersion(): Promise<string | null> {
  installedPiVersion ??= runCapture(getPiCommand(process.env.PI_ACP_PI_COMMAND), ['--version'], 800).then(result => {
    if (!result) return null
    const installed = (String(result.stdout).trim() || String(result.stderr).trim()).replace(/^v/i, '')
    return installed || null
  })
  return installedPiVersion
}

function getLatestPiVersion(): Promise<string | null> {
  latestPiVersion ??= runCapture('npm', ['view', '@earendil-works/pi-coding-agent', 'version'], 800).then(result => {
    if (!result) return null
    const latest = String(result.stdout).trim().replace(/^v/i, '')
    return latest || null
  })
  return latestPiVersion
}

function isSemver(v: string): boolean {
  return /^\d+\.\d+\.\d+(?:[-+].+)?$/.test(v)
}

function compareSemver(a: string, b: string): number {
  // Very small comparator for x.y.z (ignores pre-release/build beyond making them "not greater" unless base differs)
  const pa = a
    .split(/[.-]/)
    .slice(0, 3)
    .map(n => Number(n))
  const pb = b
    .split(/[.-]/)
    .slice(0, 3)
    .map(n => Number(n))
  for (let i = 0; i < 3; i++) {
    const da = pa[i] ?? 0
    const db = pb[i] ?? 0
    if (da > db) return 1
    if (da < db) return -1
  }
  return 0
}

export function buildMcpStartupSection(plan: McpInjectionPlanner | null | undefined): string {
  if (!plan || (!plan.serverNames.length && !plan.warnings.length)) return ''

  const lines = ['## MCP', '']
  if (plan.serverNames.length && !plan.degraded) {
    lines.push(`- Injected ${plan.serverNames.length} client server(s): ${plan.serverNames.join(', ')}`)
  } else if (plan.serverNames.length && plan.degraded) {
    lines.push(`- Skipped ${plan.serverNames.length} client server(s): ${plan.serverNames.join(', ')}`)
  }
  for (const warning of plan.warnings) lines.push(`- ${warning}`)
  lines.push('')
  return lines.join('\n')
}

export async function buildUpdateNotice(): Promise<string | null> {
  // Best-effort update check against the npm registry (async + cached so it
  // neither blocks the stdio event loop nor repeats per session/new).
  const installed = await getInstalledPiVersion()
  if (!installed || !isSemver(installed)) return null

  const latest = await getLatestPiVersion()
  if (!latest || !isSemver(latest)) return null
  if (compareSemver(latest, installed) <= 0) return null

  return `New version available: v${latest} (installed v${installed}). Run: \`npm i -g @earendil-works/pi-coding-agent\``
}

export async function buildStartupInfo(opts: {
  cwd: string
  fileCommands: FileSlashCommand[]
  updateNotice: string | null
}): Promise<string> {
  void opts.fileCommands

  const md: string[] = []

  // pi version header
  const installed = await getInstalledPiVersion()
  if (installed) {
    md.push(`pi v${installed}`)
    md.push('---')
    md.push('')
  }

  const addSection = (title: string, items: string[]) => {
    const cleaned = items.map(s => s.trim()).filter(Boolean)
    if (!cleaned.length) return

    md.push(`## ${title}`)
    for (const item of cleaned) md.push(`- ${item}`)
    md.push('')
  }

  // Context
  const contextItems: string[] = []
  const contextPath = join(opts.cwd, 'AGENTS.md')
  if (existsSync(contextPath)) contextItems.push(contextPath)
  addSection('Context', contextItems)

  // Skills
  const skillsItems: string[] = []

  const pushSkillFromRoot = (root: string) => {
    try {
      // Direct .md files in root
      for (const e of readdirSync(root)) {
        const p = join(root, e)
        try {
          const st = statSync(p)
          if (st.isFile() && e.toLowerCase().endsWith('.md')) {
            skillsItems.push(p)
          }
        } catch {
          // ignore
        }
      }

      // Recursive SKILL.md under subdirectories
      const stack: string[] = [root]
      while (stack.length) {
        const dir = stack.pop()!
        let entries: string[] = []
        try {
          entries = readdirSync(dir)
        } catch {
          continue
        }

        for (const name of entries) {
          // Skip obvious noise
          if (name === 'node_modules' || name === '.git') continue
          const p = join(dir, name)
          let st
          try {
            st = statSync(p)
          } catch {
            continue
          }
          if (st.isDirectory()) {
            stack.push(p)
          } else if (st.isFile() && name === 'SKILL.md') {
            skillsItems.push(p)
          }
        }
      }
    } catch {
      // ignore
    }
  }

  // Global skills
  const globalSkillsDir = join(getPiAgentDir(), 'skills')
  pushSkillFromRoot(globalSkillsDir)

  // Also support ~/.agents/skills (pi skill discovery)
  const legacyAgentsSkillsDir = join(process.env.HOME ?? '', '.agents', 'skills')
  pushSkillFromRoot(legacyAgentsSkillsDir)

  // Project skills (.pi/skills)
  const projectSkillsDir = join(opts.cwd, '.pi', 'skills')
  pushSkillFromRoot(projectSkillsDir)

  addSection('Skills', skillsItems)

  // Prompts
  const promptsItems: string[] = []
  const promptsDir = join(getPiAgentDir(), 'prompts')
  try {
    const prompts = readdirSync(promptsDir).filter(f => f.endsWith('.md'))
    for (const f of prompts) promptsItems.push(`/${basename(f, '.md')}`)
  } catch {
    // ignore
  }
  addSection('Prompts', promptsItems)

  // Extensions
  const extItems: string[] = []
  const extDir = join(getPiAgentDir(), 'extensions')
  try {
    const exts = readdirSync(extDir).filter(f => f.endsWith('.ts') || f.endsWith('.js'))
    for (const f of exts) extItems.push(join(extDir, f))
  } catch {
    // ignore
  }

  // Also show npm packages from pi settings (global + project). Read the two files
  // separately: pi lists extensions from both, while pi-settings' merged reader
  // lets a project `packages` array override the global one.
  const settingsPaths = [join(getPiAgentDir(), 'settings.json'), join(opts.cwd, '.pi', 'settings.json')]
  for (const settingsPath of settingsPaths) {
    try {
      const settings = JSON.parse(readFileSync(settingsPath, 'utf-8')) as any
      const pkgs: string[] = Array.isArray(settings?.packages) ? settings.packages : []
      for (const pkg of pkgs) {
        const s = String(pkg)
        if (s.startsWith('npm:')) {
          extItems.push(`${s}\n  - index.ts`)
        } else {
          extItems.push(s)
        }
      }
    } catch {
      // ignore
    }
  }

  addSection('Extensions', extItems)

  if (opts.updateNotice) {
    md.push('---')
    md.push(opts.updateNotice)
    md.push('')
  }

  // Do NOT include themes (per request).
  return md.join('\n').trim() + '\n'
}
