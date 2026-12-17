import { smokeCwd, startAgent } from './lib/harness.mjs'

// Startup info flushes as the first chunk of the first prompt; the initial
// prompt uses a dummy session id, then is re-sent with the real one.
const agent = await startAgent({ build: false })

agent.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })
agent.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: smokeCwd, mcpServers: [] } })

setTimeout(() => {
  agent.send({
    jsonrpc: '2.0',
    id: 3,
    method: 'session/prompt',
    params: { sessionId: 'dummy', prompt: [{ type: 'text', text: 'hi' }] }
  })
}, 200)

const fail = setTimeout(() => {
  console.error('FAIL: did not observe startup info')
  agent.stop()
  process.exit(1)
}, 5000)

const created = await agent.waitFor(m => m?.id === 2)
agent.send({
  jsonrpc: '2.0',
  id: 4,
  method: 'session/prompt',
  params: { sessionId: created.result.sessionId, prompt: [{ type: 'text', text: 'hi' }] }
})

await agent.waitFor(
  m =>
    m?.method === 'session/update' &&
    m.params?.update?.sessionUpdate === 'agent_message_chunk' &&
    (() => {
      const text = String(m.params?.update?.content?.text ?? '')
      return text.includes('## Context') && text.includes('## Skills') && text.includes('## Extensions')
    })()
)
clearTimeout(fail)
console.log('OK: got startup info in agent_message_chunk')
agent.stop()
process.exit(0)
