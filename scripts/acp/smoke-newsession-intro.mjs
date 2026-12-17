import { smokeCwd, startAgent } from './lib/harness.mjs'

// Verifies the session/new intro (Context/Skills/Extensions) arrives as
// session/update before any prompt was sent.
const agent = await startAgent({ build: false })

agent.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })
agent.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: smokeCwd, mcpServers: [] } })

const fail = setTimeout(() => {
  console.error('Did not receive intro before prompt.')
  agent.stop()
  process.exit(1)
}, 1500)

const created = await agent.waitFor(m => m?.id === 2)
console.log('session/new response _meta.piAcp.startupInfo present:', Boolean(created.result?._meta?.piAcp?.startupInfo))

await agent.waitFor(
  m =>
    m?.method === 'session/update' &&
    m.params?.update?.sessionUpdate === 'agent_message_chunk' &&
    (() => {
      const t = String(m.params?.update?.content?.text ?? '')
      return t.includes('## Context') && t.includes('## Skills') && t.includes('## Extensions')
    })()
)
clearTimeout(fail)
console.log('OK: got intro via session/update (before any prompt)')
agent.stop()
process.exit(0)
