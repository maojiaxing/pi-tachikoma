import { RequestError } from '@agentclientprotocol/sdk/unstable'
import { AgentError } from '../core/contracts.ts'

/** Only the SDK's own error class preserves code and data on the wire. */
export async function wireRequest<T>(request: Promise<T>): Promise<T> {
  try {
    return await request
  } catch (error) {
    if (error instanceof AgentError) throw new RequestError(error.code, error.message, error.data)
    throw error
  }
}
