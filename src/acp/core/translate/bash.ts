import { piResultParts } from './pi-tools.ts'

type BashCommandRecord = {
  command?: unknown
  cmd?: unknown
  args?: BashCommandRecord
  input?: BashCommandRecord
  rawInput?: BashCommandRecord
  toolInput?: BashCommandRecord
  details?: BashCommandRecord
}

export function isBashTool(toolName: string): boolean {
  return toolName.toLowerCase() === 'bash'
}

export function bashCommand(value: unknown): string | undefined {
  const record = value as BashCommandRecord | null | undefined
  const command =
    record?.command ??
    record?.cmd ??
    record?.args?.command ??
    record?.args?.cmd ??
    record?.input?.command ??
    record?.input?.cmd ??
    record?.rawInput?.command ??
    record?.rawInput?.cmd ??
    record?.toolInput?.command ??
    record?.toolInput?.cmd ??
    record?.details?.command ??
    record?.details?.cmd

  return typeof command === 'string' && command.trim() ? command : undefined
}

export function bashResultText(result: unknown): string {
  const parts = piResultParts(result)
  if (parts.contentText !== undefined) return parts.contentText
  return [parts.stdout, parts.stderr]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join('\n')
}

export function bashExitCode(result: unknown, isError: boolean): number {
  return piResultParts(result).exitCode ?? (isError ? 1 : 0)
}

export function bashOutputDelta(previous: string, next: string): string {
  return next.startsWith(previous) ? next.slice(previous.length) : next
}
