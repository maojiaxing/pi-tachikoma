// Smoke test for ACP session/load in pi-acp
//
// Runs:
// 1) initialize
// 2) session/new
// 3) session/prompt
// 4) new process: session/load for the created sessionId

import { smokeCwd, startAgent } from './lib/harness.mjs'

async function createAndPrompt() {
  const agent = await startAgent({ build: false })
  agent.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })
  agent.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: smokeCwd, mcpServers: [] } })

  const created = await agent.waitFor(m => m?.id === 2)
  if (!created.result?.sessionId) throw new Error('No sessionId')
  agent.send({
    jsonrpc: '2.0',
    id: 3,
    method: 'session/prompt',
    params: { sessionId: created.result.sessionId, prompt: [{ type: 'text', text: 'Hello' }] }
  })
  await agent.waitFor(m => m?.id === 3)
  agent.stop()
  return created.result.sessionId
}

async function loadAndCountReplay(sessionId) {
  const agent = await startAgent({ build: false, echo: false })
  agent.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })
  agent.send({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/load',
    params: { sessionId, cwd: smokeCwd, mcpServers: [] }
  })

  // waitFor consumes the messages it scans, so count replay updates in the predicate.
  let replayUpdates = 0
  const response = await agent.waitFor(m => {
    if (m?.method === 'session/update') replayUpdates++
    return m?.id === 2
  })
  agent.stop()
  if (!Array.isArray(response.result?.configOptions)) {
    throw new Error(`Unexpected session/load result: ${JSON.stringify(response.result)?.slice(0, 200)}`)
  }
  return replayUpdates
}

const sessionId = await createAndPrompt()
const replayUpdates = await loadAndCountReplay(sessionId)
if (replayUpdates === 0) throw new Error('Expected session/load to replay updates')
console.log('OK session/load smoke:', { sessionId, replayUpdates })
