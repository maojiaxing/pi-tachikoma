import type { ContentBlock, ToolCallContent } from '../events.ts'
import { z } from 'zod'

// Runtime validator for core ContentBlock; the ZodType<ContentBlock> binding keeps it aligned.
const zAnnotations = z
  .object({
    audience: z
      .array(z.enum(['user', 'assistant']))
      .nullable()
      .optional(),
    lastModified: z.string().nullable().optional(),
    priority: z.number().min(0).max(1).nullable().optional()
  })
  .passthrough()
  .nullable()
  .optional()
const zMeta = z.record(z.unknown()).nullable().optional()
const zResourceContents = z.union([
  z.object({ uri: z.string(), text: z.string(), mimeType: z.string().nullable().optional() }).passthrough(),
  z.object({ uri: z.string(), blob: z.string(), mimeType: z.string().nullable().optional() }).passthrough()
])
const zContentBlock: z.ZodType<ContentBlock> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string(), annotations: zAnnotations, _meta: zMeta }).passthrough(),
  z
    .object({
      type: z.literal('image'),
      data: z.string(),
      mimeType: z.string(),
      annotations: zAnnotations,
      _meta: zMeta
    })
    .passthrough(),
  z
    .object({
      type: z.literal('audio'),
      data: z.string(),
      mimeType: z.string(),
      annotations: zAnnotations,
      _meta: zMeta
    })
    .passthrough(),
  z
    .object({
      type: z.literal('resource_link'),
      uri: z.string(),
      name: z.string(),
      title: z.string().nullable().optional(),
      description: z.string().nullable().optional(),
      mimeType: z.string().nullable().optional(),
      annotations: zAnnotations,
      _meta: zMeta
    })
    .passthrough(),
  z
    .object({ type: z.literal('resource'), resource: zResourceContents, annotations: zAnnotations, _meta: zMeta })
    .passthrough()
])

const outputSchema = z.object({
  stdout: z.unknown().optional(),
  stderr: z.unknown().optional(),
  output: z.unknown().optional(),
  exitCode: z.unknown().optional(),
  code: z.unknown().optional()
})
const detailsSchema = outputSchema.extend({ diff: z.unknown().optional() })
const resultSchema = outputSchema.extend({
  content: z.unknown().optional(),
  details: z.unknown().optional(),
  text: z.unknown().optional()
})
export const zToolCallContent: z.ZodType<ToolCallContent> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('content'), content: zContentBlock, _meta: zMeta }).passthrough(),
  z
    .object({
      type: z.literal('diff'),
      path: z.string(),
      absolutePath: z.string().optional(),
      oldText: z.string().nullable().optional(),
      newText: z.string(),
      _meta: zMeta
    })
    .passthrough(),
  z.object({ type: z.literal('terminal'), terminalId: z.string(), _meta: zMeta }).passthrough()
])

const omittedContent = '[Unsupported or malformed tool content omitted.]'

function textContent(text: string): ToolCallContent[] {
  return text ? [{ type: 'content', content: { type: 'text', text } }] : []
}

/** Project portable native blocks without turning malformed binary content into visible JSON. */
export function toolResultToContent(result: unknown, opts?: { binaryResourcesAsLinks?: boolean }): ToolCallContent[] {
  if (!result) return []
  const parsed = resultSchema.safeParse(result)
  if (!parsed.success) return textContent(boundedFallback(result))
  const value = parsed.data
  const details = detailsSchema.safeParse(value.details)
  const diff = details.success ? details.data.diff : undefined
  if (typeof diff === 'string' && diff.trim()) return textContent(diff)

  const output: z.infer<typeof outputSchema> = details.success ? details.data : {}
  const string = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
  const stdout = string(output.stdout) ?? string(value.stdout) ?? string(output.output) ?? string(value.output)
  const stderr = string(output.stderr) ?? string(value.stderr)
  const fallback =
    stdout?.trim() || stderr?.trim()
      ? toolResultToText({ ...value, details: output, content: undefined })
      : typeof value.text === 'string'
        ? value.text
        : typeof value.content === 'string'
          ? value.content
          : ''

  if (Array.isArray(value.content)) {
    let hasValidBlock = false
    const content = value.content.flatMap((block: unknown): ToolCallContent[] => {
      const parsedBlock = zContentBlock.safeParse(block)
      if (!parsedBlock.success) return textContent(omittedContent)
      hasValidBlock = true
      const content = parsedBlock.data
      if (
        opts?.binaryResourcesAsLinks &&
        content.type === 'resource' &&
        'blob' in content.resource &&
        !content.resource.mimeType?.toLowerCase().startsWith('image/')
      ) {
        // Some renderers treat every embedded blob as an image; link non-image resources instead.
        const { uri, mimeType } = content.resource
        return [
          {
            type: 'content',
            content: {
              type: 'resource_link',
              uri,
              name: uri,
              ...(mimeType === undefined ? {} : { mimeType }),
              ...(content.annotations === undefined ? {} : { annotations: content.annotations }),
              ...(content._meta === undefined ? {} : { _meta: content._meta })
            }
          }
        ]
      }
      return [{ type: 'content', content }]
    })
    return hasValidBlock || !fallback ? content : textContent(boundedText(fallback))
  }
  if (fallback) return textContent(boundedText(fallback))
  if (value.content !== undefined && value.content !== null) return textContent(omittedContent)
  return textContent(boundedFallback(result))
}

function boundedFallback(result: unknown): string {
  return boundedText(toolResultToText(result))
}

/** Canonical shape view over a pi tool result: stdout/stderr/exitCode can sit on
 * the record or its `details`; content is a list of text blocks. */
export function piResultParts(result: unknown): {
  stdout?: string
  stderr?: string
  exitCode?: number
  contentText: string | undefined
} {
  const record = (result ?? {}) as Record<string, unknown>
  const details = (record.details ?? {}) as Record<string, unknown>
  const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
  const number = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined)
  if (Array.isArray(record.content)) {
    const texts = (record.content as unknown[])
      .map((block: unknown) =>
        block &&
        typeof block === 'object' &&
        'type' in block &&
        'text' in block &&
        (block as { type: unknown }).type === 'text'
          ? text((block as { text: unknown }).text)
          : ''
      )
      .filter(Boolean)
    if (texts.length) return { contentText: texts.join('') }
  }
  return {
    stdout: text(details.stdout) ?? text(record.stdout) ?? text(details.output) ?? text(record.output),
    stderr: text(details.stderr) ?? text(record.stderr),
    exitCode: number(details.exitCode) ?? number(record.exitCode) ?? number(details.code) ?? number(record.code),
    contentText: undefined
  }
}

function boundedText(text: string): string {
  const limit = 16_000
  return text.length > limit ? `${text.slice(0, limit)}\n[Tool result truncated.]` : text
}

export function toolResultToText(result: unknown): string {
  if (!result) return ''

  const details = (result as any)?.details

  // pi's edit tool returns a terse success message in content and the full unified diff in details.diff.
  const diff = details?.diff
  if (typeof diff === 'string' && diff.trim()) {
    return diff
  }

  const parts = piResultParts(result)
  if (parts.contentText !== undefined) return parts.contentText
  const { stdout, stderr, exitCode } = parts

  if ((typeof stdout === 'string' && stdout.trim()) || (typeof stderr === 'string' && stderr.trim())) {
    const rendered: string[] = []
    if (typeof stdout === 'string' && stdout.trim()) rendered.push(stdout)
    if (typeof stderr === 'string' && stderr.trim()) rendered.push(`stderr:\n${stderr}`)
    if (typeof exitCode === 'number') rendered.push(`exit code: ${exitCode}`)
    return rendered.join('\n\n').trimEnd()
  }

  try {
    return JSON.stringify(result, null, 2)
  } catch {
    return String(result)
  }
}
