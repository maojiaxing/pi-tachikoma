import { smokeCwd, startAgent } from './lib/harness.mjs'

const agent = await startAgent()

agent.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })
agent.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: smokeCwd, mcpServers: [] } })

const created = await agent.waitFor(m => m?.id === 2)
const sessionId = created.result.sessionId

agent.send({
  jsonrpc: '2.0',
  id: 3,
  method: 'session/prompt',
  params: { sessionId, prompt: [{ type: 'text', text: '/queue' }] }
})
await agent.waitFor(m => m?.id === 3)
agent.send({
  jsonrpc: '2.0',
  id: 4,
  method: 'session/prompt',
  params: { sessionId, prompt: [{ type: 'text', text: '/queue all' }] }
})
await agent.waitFor(m => m?.id === 4)

setTimeout(() => agent.stop(), 100)
