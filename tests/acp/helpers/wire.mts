import { ndJsonStream } from '@agentclientprotocol/sdk/unstable'
import { connectPiAgent } from '../../../src/acp/connection.ts'

export type Wire = {
  server: ReturnType<typeof connectPiAgent>
  /** Every decoded message so far, in arrival order. */
  received: Array<Record<string, unknown>>
  send: (value: unknown) => Promise<void>
  request: (id: number, method: string, params: unknown) => Promise<Record<string, unknown>>
  next: () => Promise<Record<string, unknown>>
  /** Resolve with the next message matching `predicate` (consumes non-matches). */
  waitFor: (predicate: (message: Record<string, unknown>) => boolean) => Promise<Record<string, unknown>>
}

export async function startWire(): Promise<Wire> {
  const input = new TransformStream<Uint8Array>()
  const output = new TransformStream<Uint8Array>()
  const server = connectPiAgent(ndJsonStream(output.writable, input.readable))
  const writer = input.writable.getWriter()
  const reader = output.readable.getReader()
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  let buffered = ''
  const messages: Array<Record<string, unknown>> = []
  const pending: Array<(value: Record<string, unknown>) => void> = []
  const received: Array<Record<string, unknown>> = []
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffered += decoder.decode(value, { stream: true })
        let index: number
        while ((index = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, index)
          buffered = buffered.slice(index + 1)
          if (!line.trim()) continue
          const message = JSON.parse(line) as Record<string, unknown>
          received.push(message)
          const waiter = pending.shift()
          if (waiter) waiter(message)
          else messages.push(message)
        }
      }
    } catch {
      // stream closed
    }
  })()
  return {
    server,
    received,
    send: value => writer.write(encoder.encode(`${JSON.stringify(value)}\n`)),
    async request(this: Wire, id, method, params) {
      await this.send({ jsonrpc: '2.0', id, method, params })
      return this.waitFor(message => message.id === id)
    },
    next: () =>
      new Promise(resolve => {
        const message = messages.shift()
        if (message) resolve(message)
        else pending.push(resolve)
      }),
    async waitFor(predicate: (message: Record<string, unknown>) => boolean) {
      for (;;) {
        const message = await new Promise<Record<string, unknown>>(resolve => {
          const queued = messages.shift()
          if (queued) resolve(queued)
          else pending.push(resolve)
        })
        if (predicate(message)) return message
      }
    }
  }
}
