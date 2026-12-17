// ACP v2 smoke: initialize with protocolVersion 2, run one turn, assert the
// v2 lifecycle (user_message, state_update, messageId response).
import { smokeCwd, startAgent } from './lib/harness.mjs'

const agent = await startAgent()
const seenUpdates = []
let userMessageId
agent.onMessage(m => {
  if (m?.method !== 'session/update') return
  const update = m.params.update
  seenUpdates.push(update.sessionUpdate)
  if (update.sessionUpdate === 'user_message') userMessageId = update.messageId
})

agent.send({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: 2, info: { name: 'smoke-v2', version: '0.0.0' }, capabilities: {} }
})
const init = await agent.waitFor(m => m?.id === 1)
if (init.result?.protocolVersion !== 2) {
  agent.stop()
  throw new Error(`Failed to negotiate v2: ${JSON.stringify(init)}`)
}
agent.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: smokeCwd, mcpServers: [] } })

const created = await agent.waitFor(m => m?.id === 2)
agent.send({
  jsonrpc: '2.0',
  id: 3,
  method: 'session/prompt',
  params: { sessionId: created.result.sessionId, prompt: [{ type: 'text', text: 'Reply with exactly: v2 ok' }] }
})

const promptResult = await agent.waitFor(m => (m?.id === 3 && m.result !== undefined) || m?.error !== undefined)
agent.stop()


const checks = [
  ['prompt response identifies the echoed user message', typeof userMessageId === 'string' && promptResult?.result?.messageId === userMessageId],
  ['user_message update seen', seenUpdates.includes('user_message')],
  ['state_update (running/idle) seen', seenUpdates.includes('state_update')],
  ['assistant chunk seen', seenUpdates.includes('agent_message_chunk')]
]

let failed = false
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`)
  if (!ok) failed = true
}
console.log('updates observed:', seenUpdates.join(', '))
console.log('prompt response:', JSON.stringify(promptResult?.result ?? promptResult?.error))
process.exit(failed ? 1 : 0)
