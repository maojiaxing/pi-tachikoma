/**
 * Typed projections over untyped pi RPC results (get_state / get_messages /
 * get_available_models). Malformed fields read as absent, matching the
 * defensive narrowing the call sites previously did inline.
 */

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

export function piStateSessionId(state: unknown): string | null {
  const v = record(state).sessionId
  return typeof v === 'string' ? v : null
}

export function piStateSessionFile(state: unknown): string | null {
  const v = record(state).sessionFile
  return typeof v === 'string' ? v : null
}

export function piStateMessageCount(state: unknown): number {
  const v = record(state).messageCount
  return typeof v === 'number' ? v : 0
}

export function piStateAutoCompactionEnabled(state: unknown): boolean {
  return Boolean(record(state).autoCompactionEnabled)
}

export function piStateDeliveryMode(state: unknown, key: 'steeringMode' | 'followUpMode'): string {
  return String(record(state)[key] ?? '')
}

export function piMessagesList(data: unknown): unknown[] {
  const messages = record(data).messages
  return Array.isArray(messages) ? messages : []
}

export function piModelsList(data: unknown): unknown[] {
  const models = record(data).models
  return Array.isArray(models) ? models : []
}
