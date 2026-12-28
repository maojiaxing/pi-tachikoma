import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import type { AcpClient, ClientCapabilities, PromptResponse } from './contracts.ts'
import type { AvailableCommand } from './events.ts'
import type { PiAcpSession } from './session.ts'
import {
  piStateAutoCompactionEnabled,
  piStateDeliveryMode,
  piStateMessageCount,
  piStateSessionFile
} from '../../pi-rpc/views.ts'

export function builtinAvailableCommands(): AvailableCommand[] {
  return [
    {
      name: 'compact',
      description: 'Manually compact the session context',
      input: { hint: 'optional custom instructions' }
    },
    {
      name: 'autocompact',
      description: 'Toggle automatic context compaction',
      input: { hint: 'on|off|toggle' }
    },
    {
      name: 'export',
      description: 'Export session to an HTML file in the session cwd'
    },
    {
      name: 'session',
      description: 'Show session stats (messages, tokens, cost, session file)'
    },
    {
      name: 'name',
      description: 'Set session display name',
      input: { hint: '<name>' }
    },
    {
      name: 'steering',
      description: 'Get/set pi steering message delivery mode (how queued steering messages are delivered)',
      input: { hint: '(no args to show) all | one-at-a-time' }
    },
    {
      name: 'follow-up',
      description: 'Get/set pi follow-up message delivery mode (how queued follow-up messages are delivered)',
      input: { hint: '(no args to show) all | one-at-a-time' }
    },
    {
      name: 'changelog',
      description: 'Show pi changelog'
    }
  ]
}

export function mergeCommands(a: AvailableCommand[], b: AvailableCommand[]): AvailableCommand[] {
  // The second argument carries the adapter built-ins, which are dispatched first;
  // their advertised descriptions must also win on name conflicts.
  const out: AvailableCommand[] = []
  const seen = new Set<string>()

  for (const c of [...b, ...a]) {
    if (seen.has(c.name)) continue
    seen.add(c.name)
    out.push(c)
  }

  return out
}

export type BuiltinCommandContext = {
  session: PiAcpSession
  conn: AcpClient
  args: string[]
  clientCapabilities: ClientCapabilities
  signal?: AbortSignal
  /** Emits the standard agent_message_chunk reply and returns the end_turn response. */
  reply: (text: string) => Promise<PromptResponse>
}

type BuiltinCommandHandler = (ctx: BuiltinCommandContext) => Promise<PromptResponse>

async function runCompact(ctx: BuiltinCommandContext): Promise<PromptResponse> {
  const customInstructions = ctx.args.join(' ').trim() || undefined
  const compact = await ctx.session.compact(customInstructions, ctx.signal)
  if (compact.cancelled) return { stopReason: 'cancelled' }
  const res = compact.result
  if (ctx.clientCapabilities.session?.compaction != null) return { stopReason: 'end_turn' }

  const r: any = res && typeof res === 'object' ? (res as any) : null
  const tokensBefore = typeof r?.tokensBefore === 'number' ? r.tokensBefore : null
  const summary = typeof r?.summary === 'string' ? r.summary : null

  const headerLines = [
    `Compaction completed.${customInstructions ? ' (custom instructions applied)' : ''}`,
    tokensBefore !== null ? `Tokens before: ${tokensBefore}` : null
  ].filter(Boolean)

  const text = headerLines.join('\n') + (summary ? `\n\n${summary}` : '')

  return ctx.reply(text)
}

async function runSessionStats(ctx: BuiltinCommandContext): Promise<PromptResponse> {
  const stats = await ctx.session.proc.getSessionStats()

  const lines: string[] = []
  if (stats?.sessionId) lines.push(`Session: ${stats.sessionId}`)
  if (stats?.sessionFile) lines.push(`Session file: ${stats.sessionFile}`)
  if (typeof stats?.totalMessages === 'number') lines.push(`Messages: ${stats.totalMessages}`)

  if (typeof stats?.cost === 'number') lines.push(`Cost: ${stats.cost}`)

  const t = stats?.tokens
  if (t && typeof t === 'object') {
    const parts: string[] = []
    if (typeof t.input === 'number') parts.push(`in ${t.input}`)
    if (typeof t.output === 'number') parts.push(`out ${t.output}`)
    if (typeof t.cacheRead === 'number') parts.push(`cache read ${t.cacheRead}`)
    if (typeof t.cacheWrite === 'number') parts.push(`cache write ${t.cacheWrite}`)
    if (typeof t.total === 'number') parts.push(`total ${t.total}`)
    if (parts.length) lines.push(`Tokens: ${parts.join(', ')}`)
  }

  // Fallback if stats shape changes.
  const text = lines.length ? lines.join('\n') : `Session stats:\n${JSON.stringify(stats, null, 2)}`

  return ctx.reply(text)
}

async function runName(ctx: BuiltinCommandContext): Promise<PromptResponse> {
  const name = ctx.args.join(' ').trim()
  if (!name) return ctx.reply('Usage: /name <name>')

  try {
    await ctx.session.setSessionName(name)
  } catch (e) {
    const msg = errorMessage(e)
    const hint = /set_session_name/i.test(msg)
      ? ' This requires a newer pi version that supports `set_session_name` in RPC mode.'
      : ''

    return ctx.reply(`Failed to set session name: ${msg}${hint}`)
  }

  return ctx.reply(`Session name set: ${name}`)
}

/** /steering and /follow-up differ only in RPC method, state key and label. */
function deliveryModeCommand(config: {
  cmd: 'steering' | 'follow-up'
  label: string
  stateKey: 'steeringMode' | 'followUpMode'
  set: (session: PiAcpSession, mode: 'all' | 'one-at-a-time') => Promise<void>
}): BuiltinCommandHandler {
  return async ctx => {
    const modeRaw = String(ctx.args[0] ?? '').toLowerCase()
    const current = piStateDeliveryMode(await ctx.session.proc.getState(), config.stateKey)

    // If no arg, just report current.
    if (!modeRaw) return ctx.reply(`${config.label} mode: ${current || 'unknown'}`)

    if (modeRaw !== 'all' && modeRaw !== 'one-at-a-time') {
      return ctx.reply(`Usage: /${config.cmd} all | /${config.cmd} one-at-a-time`)
    }

    await config.set(ctx.session, modeRaw)

    return ctx.reply(`${config.label} mode set to: ${modeRaw}`)
  }
}

async function runChangelog(ctx: BuiltinCommandContext): Promise<PromptResponse> {
  // Read pi's installed CHANGELOG.md. Adapter-side, no model call.
  const findChangelog = (): string | null => {
    // 1) Locate the installed pi package by resolving the `pi` executable.
    // On Node installs, `pi` typically resolves to .../@earendil-works/pi-coding-agent/dist/cli.js
    try {
      const whichCmd = process.platform === 'win32' ? 'where' : 'which'
      const which = spawnSync(whichCmd, ['pi'], { encoding: 'utf-8' })
      const piPath = String(which.stdout ?? '')
        .split(/\r?\n/)[0]
        ?.trim()

      if (piPath) {
        const resolved = realpathSync(piPath)
        const pkgRoot = dirname(dirname(resolved))
        const p = join(pkgRoot, 'CHANGELOG.md')
        if (existsSync(p)) return p
      }
    } catch {
      // ignore
    }

    // 2) Fallback: ask npm where global modules live.
    try {
      const npmRoot = spawnSync('npm', ['root', '-g'], { encoding: 'utf-8' })
      const root = String(npmRoot.stdout ?? '').trim()
      if (root) {
        const p = join(root, '@earendil-works', 'pi-coding-agent', 'CHANGELOG.md')
        if (existsSync(p)) return p
      }
    } catch {
      // ignore
    }

    return null
  }

  const changelogPath = findChangelog()
  if (!changelogPath) {
    return ctx.reply("Changelog not found (couldn't locate pi installation).")
  }

  let text = ''
  try {
    text = readFileSync(changelogPath, 'utf-8')
  } catch (e) {
    return ctx.reply(`Failed to read changelog: ${errorMessage(e)}`)
  }

  // Keep it reasonably sized in chat.
  const maxChars = 20_000
  if (text.length > maxChars) text = text.slice(0, maxChars) + '\n\n...(truncated)...'

  return ctx.reply(text)
}

async function runExport(ctx: BuiltinCommandContext): Promise<PromptResponse> {
  // For now we always export into the session cwd and do not accept a user-provided path.
  // IMPORTANT: pi's export_html reads the session JSONL file. If it doesn't exist yet
  // (no messages) or is empty, pi throws and RPC mode emits an uncorrelated parse error
  // (no id), which would otherwise hang our request. So we guard here.
  const session = ctx.session
  const state = await session.proc.getState()
  const sessionFile = piStateSessionFile(state)
  const messageCount = piStateMessageCount(state)

  if (!sessionFile || messageCount === 0 || !existsSync(sessionFile)) {
    return ctx.reply('Nothing to export yet (no session messages). Send a prompt first.')
  }

  try {
    const raw = readFileSync(sessionFile, 'utf-8')
    if (raw.trim().length === 0) {
      return ctx.reply('Nothing to export yet (empty session file). Send a prompt first.')
    }
  } catch {
    return ctx.reply("Couldn't read session file for export. Try sending a prompt first.")
  }

  const safeSessionId = session.sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')
  const outputPath = join(session.cwd, `pi-session-${safeSessionId}.html`)

  let resultPath = ''
  try {
    const result = await session.proc.exportHtml(outputPath)
    resultPath = result.path
  } catch (e) {
    return ctx.reply(`Export failed: ${errorMessage(e)}`)
  }

  if (!resultPath) {
    return ctx.reply('Export failed: no output path returned by pi.')
  }

  const uri = `file://${resultPath}`

  // Emit a short prefix + a resource link. Many clients concatenate chunks into a single
  // assistant message, so this avoids the "link + duplicate plain text" look.
  await ctx.conn.sessionUpdate({
    sessionId: session.sessionId,
    update: {
      type: 'agent_message_chunk',
      content: {
        type: 'text',
        text: 'Session exported: '
      }
    }
  })

  await ctx.conn.sessionUpdate({
    sessionId: session.sessionId,
    update: {
      type: 'agent_message_chunk',
      content: {
        type: 'resource_link',
        name: `pi-session-${safeSessionId}.html`,
        uri,
        mimeType: 'text/html',
        title: 'Session exported'
      }
    }
  })

  return { stopReason: 'end_turn' }
}

async function runAutocompact(ctx: BuiltinCommandContext): Promise<PromptResponse> {
  const mode = (ctx.args[0] ?? 'toggle').toLowerCase()
  let enabled: boolean | null = null
  if (mode === 'on' || mode === 'true' || mode === 'enable' || mode === 'enabled') enabled = true
  else if (mode === 'off' || mode === 'false' || mode === 'disable' || mode === 'disabled') enabled = false

  if (enabled === null) {
    // toggle: read current state and invert.
    const current = piStateAutoCompactionEnabled(await ctx.session.proc.getState())
    enabled = !current
  }

  await ctx.session.proc.setAutoCompaction(enabled)

  return ctx.reply(`Auto-compaction ${enabled ? 'enabled' : 'disabled'}.`)
}

const handlers: Record<string, BuiltinCommandHandler> = {
  compact: runCompact,
  session: runSessionStats,
  name: runName,
  steering: deliveryModeCommand({
    cmd: 'steering',
    label: 'Steering',
    stateKey: 'steeringMode',
    set: (session, mode) => session.proc.setSteeringMode(mode)
  }),
  'follow-up': deliveryModeCommand({
    cmd: 'follow-up',
    label: 'Follow-up',
    stateKey: 'followUpMode',
    set: (session, mode) => session.proc.setFollowUpMode(mode)
  }),
  changelog: runChangelog,
  export: runExport,
  autocompact: runAutocompact
}

/**
 * Runs an adapter built-in slash command. Returns null when `cmd` is not a
 * built-in, so the prompt falls through to the pi session.
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function runBuiltinCommand(
  cmd: string,
  ctx: Omit<BuiltinCommandContext, 'reply'>,
  onMatch: () => Promise<void>
): Promise<PromptResponse | null> {
  const handler = handlers[cmd]
  if (!handler) return null
  await onMatch()

  const reply = async (text: string): Promise<PromptResponse> => {
    await ctx.conn.sessionUpdate({
      sessionId: ctx.session.sessionId,
      update: {
        type: 'agent_message_chunk',
        content: { type: 'text', text }
      }
    })
    return { stopReason: 'end_turn' }
  }

  return handler({ ...ctx, reply })
}
