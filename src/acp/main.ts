import { ndJsonStream } from '@agentclientprotocol/sdk/unstable'
import { connectPiAgent } from './connection.ts'
import { PiRpcProcess } from '../pi-rpc/process.ts'

const input = new WritableStream<Uint8Array>({
  write(chunk) {
    return new Promise<void>(resolve => {
      if (process.stdout.destroyed || !process.stdout.writable) return resolve()

      try {
        process.stdout.write(chunk, err => {
          void err
          resolve()
        })
      } catch {
        // Common: ERR_STREAM_DESTROYED ("Cannot call write after a stream was destroyed").
        resolve()
      }
    })
  }
})

const output = new ReadableStream<Uint8Array>({
  start(controller) {
    process.stdin.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)))
    process.stdin.on('end', () => controller.close())
    process.stdin.on('error', err => controller.error(err))
  }
})

const stream = ndJsonStream(input, output)

const server = connectPiAgent(stream)

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  try {
    server.dispose()
  } catch {
    // ignore
  }
  await PiRpcProcess.shutdownChildren()
  process.exit(0)
}

// The plugin's private IPC channel closes on a host signal or host death, even if editor stdin stays open.
process.on('disconnect', shutdown)
if (!process.connected) void shutdown()
process.stdin.on('end', shutdown)
process.stdin.on('close', shutdown)

process.stdin.resume()
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

// Avoid crashing if the client closes stdout early.
process.stdout.on('error', shutdown)
