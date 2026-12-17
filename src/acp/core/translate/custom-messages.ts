import { randomUUID } from 'node:crypto'
import type { AgentEvent, ContentBlock } from '../events.ts'

/** How a pi custom (extension) message is presented in the client transcript. */
export type CustomMessagePresentation = {
  /**
   * 'message' streams into the assistant transcript; 'thought' streams as
   * background analysis, which clients commonly render collapsed and visually
   * distinct; 'hidden' suppresses the message entirely.
   */
  channel: 'message' | 'thought' | 'hidden'
  /** Source label rendered before the content. */
  label: string
}

const customPresentations = new Map<string, CustomMessagePresentation>()

/**
 * Register a presentation for a custom message type. Unlisted types default to
 * a message labeled with the raw custom type. Forks register their own
 * extension types instead of editing the default.
 */
export function registerCustomPresentation(customType: string, presentation: CustomMessagePresentation): void {
  customPresentations.set(customType, presentation)
}

export function customPresentation(customType: string): CustomMessagePresentation {
  return customPresentations.get(customType) ?? { channel: 'message', label: customType }
}

/**
 * System-voice notice (adapter or extension notifications) as a labeled
 * blockquote, padded with blank lines so it separates from adjacent streamed
 * assistant text in clients that concatenate chunks.
 */
export function formatPiNotice(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n')
  return `\n\n${formatCustomText('pi notice', normalized)}\n\n`
}

/** A pi notice as an ACP update: `notice` when the client supports notices,
 * else a labeled chunk so the message still reaches the transcript. */
export function piNoticeUpdate(
  title: string,
  severity: 'info' | 'warning' | 'error',
  noticesSupported: boolean
): AgentEvent {
  return noticesSupported
    ? { type: 'notice', title, severity }
    : {
        type: 'agent_message_chunk',
        content: { type: 'text', text: formatPiNotice(title) },
        _meta: { piAcp: { notify: { level: severity } } }
      }
}

/**
 * Blockquote the content behind a bold label so extension output reads as a
 * distinct block in markdown renderers instead of assistant prose.
 */
export function formatCustomText(label: string, text: string): string {
  const quoted = text
    .split('\n')
    .map(line => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
  return `> **${label}**\n>\n${quoted}`
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/**
 * Translate a pi custom message (live event, replayed history message, or
 * persisted `custom_message` entry) into ACP session updates. Returns an empty
 * array for non-custom messages, `display: false`, or unknown presentation
 * channels.
 */
export function customMessageUpdates(message: unknown): AgentEvent[] {
  const msg = record(message)
  if (!msg || msg.role !== 'custom' || msg.display === false) return []

  const customType = typeof msg.customType === 'string' && msg.customType ? msg.customType : 'extension'
  const { channel, label } = customPresentation(customType)
  if (channel === 'hidden') return []

  const blocks: ContentBlock[] = []
  const pushText = (text: string): void => {
    const trimmed = text.trim()
    if (!trimmed) return
    blocks.push({ type: 'text', text: formatCustomText(label, trimmed), _meta: { customType } })
  }

  if (typeof msg.content === 'string') {
    pushText(msg.content)
  } else if (Array.isArray(msg.content)) {
    for (const item of msg.content) {
      const block = record(item)
      if (block?.type === 'text' && typeof block.text === 'string') pushText(block.text)
      else if (block?.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string') {
        blocks.push({ type: 'image', data: block.data, mimeType: block.mimeType, _meta: { customType } })
      }
    }
  }
  if (blocks.length === 0) return []

  const type = channel === 'thought' ? 'agent_thought_chunk' : 'agent_message_chunk'
  const id = typeof msg.id === 'string' && msg.id ? `pi-custom:${msg.id}` : `pi-custom:${randomUUID()}`
  const messageId = channel === 'thought' ? `${id}:thought` : id
  return blocks.map(content => ({ type, messageId, content }) satisfies AgentEvent)
}
