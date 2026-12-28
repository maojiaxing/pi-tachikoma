import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const enabled = process.env.PI_ACP_TEST_REAL_PI === '1'
const packageRoot = fileURLToPath(new URL('../../', import.meta.url))
const piCommand = process.env.PI_ACP_TEST_PI_COMMAND ?? 'pi'

function localReplyServer(): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    request.resume()
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [delta, finish_reason] of [[{ role: 'assistant', content: 'PI ACP LOOPBACK OK' }, null], [{}, 'stop']]) {
      response.write(`data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', created: 1, model: 'test', choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
    }
    response.end('data: [DONE]\n\n')
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') return reject(new Error('No loopback address'))
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}/v1` })
    })
  })
}

async function rpc(child: ChildProcessWithoutNullStreams, messages: AsyncIterator<string>, notifications: Record<string, any>[], id: string, method: string, params: Record<string, unknown>) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  for (;;) {
    const item = await messages.next()
    assert.equal(item.done, false, `ACP exited during ${method}`)
    const message = JSON.parse(item.value) as Record<string, any>
    assert.equal(message.jsonrpc, '2.0', `non-ACP frame: ${item.value}`)
    if (message.method) {
      assert.ok(['_auth/status_update', 'session/update'].includes(message.method), message.method)
      notifications.push(message)
    }
    else if (message.id === id) {
      assert.equal(message.error, undefined, `${method}: ${JSON.stringify(message.error)}`)
      return message.result as Record<string, any>
    } else assert.fail(`unexpected ACP frame: ${item.value}`)
  }
}

test('real Pi plugin completes an ACP prompt against a loopback OpenAI provider', { skip: !enabled && 'set PI_ACP_TEST_REAL_PI=1 to run the local real-Pi integration test', timeout: 90_000 }, async t => {
  const { server, baseUrl } = await localReplyServer()
  t.after(() => new Promise(resolve => server.close(resolve)))
  const home = mkdtempSync(join(tmpdir(), 'tachikoma acp real pi-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const agentDir = join(home, 'agent')
  mkdirSync(agentDir)
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { local: { baseUrl, apiKey: 'loopback-only', api: 'openai-completions', models: [{ id: 'test', name: 'Local test', reasoning: false }] } } }))
  const pids = join(home, 'rpc-pids')
  mkdirSync(join(agentDir, 'extensions'))
  writeFileSync(join(agentDir, 'extensions/pid.ts'), 
    "import { appendFileSync } from 'node:fs'; export default pi => pi.on('session_start', () => { if (process.argv.includes('--mode') && !process.argv.includes('--acp')) appendFileSync(" + JSON.stringify(pids) + ", JSON.stringify([process.pid, process.ppid]) + '\\n') })")
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: 'local', defaultModel: 'test', quietStartup: true, packages: [process.env.PI_ACP_TEST_PACKAGE_PATH ?? packageRoot] }))

  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    SYSTEMROOT: process.env.SYSTEMROOT,
    TEMP: home,
    TMP: home,
    PI_CODING_AGENT_DIR: agentDir,
    PI_ACP_PI_COMMAND: piCommand,
    PI_OFFLINE: '1',
    npm_config_offline: 'true'
  }
  for (const version of [1, 2]) {
    const child = spawn(piCommand, ['--mode', 'rpc', '--acp'], { cwd: home, env, stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000, killSignal: 'SIGKILL' })
    const messages = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const notifications: Record<string, any>[] = []
    const closed = once(child, 'close')
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    try {
      const params = version === 1 ? { protocolVersion: 1, clientCapabilities: {} } : { protocolVersion: 2, info: { name: 'loopback-test', version: '1' }, capabilities: {} }
      assert.equal((await rpc(child, messages, notifications, `${version}-init`, 'initialize', params)).protocolVersion, version)
      const created = await rpc(child, messages, notifications, `${version}-new`, 'session/new', { cwd: home, mcpServers: [] })
      const { sessionId } = created
      const optionId = version === 1 ? 'id' : 'configId'
      const hasModel = (result: Record<string, any>) => result.configOptions?.some((option: Record<string, unknown>) => option[optionId] === 'model')
      assert.ok(hasModel(created), `v${version} new session missing model option`)
      const answer = await rpc(child, messages, notifications, `${version}-prompt`, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hello' }] })
      if (version === 2) {
        assert.ok(typeof answer.messageId === 'string' && notifications.some(message => message.params?.update?.sessionUpdate === 'user_message' && message.params.update.messageId === answer.messageId))
      }
      assert.ok(notifications.some(message => message.params?.update?.content?.text === 'PI ACP LOOPBACK OK'), `v${version} did not emit the local model reply; stderr: ${stderr}`)
      await rpc(child, messages, notifications, `${version}-close`, 'session/close', { sessionId })
      const setup = { sessionId, cwd: home, mcpServers: [] }
      const resumed = await rpc(child, messages, notifications, `${version}-resume`, 'session/resume', {
        ...setup, ...(version === 2 ? { replayFrom: { type: 'start' } } : {})
      })
      assert.ok(hasModel(resumed), `v${version} resumed session missing model option`)
      if (version === 2) {
        const inputs = notifications.map(n => n.params?.update).filter(u => u?.sessionUpdate === 'user_message_chunk')
        assert.deepEqual(inputs.map(u => [u.messageId, u.content.text]), [[answer.messageId, 'hello']])
      }
      const fork = await rpc(child, messages, notifications, `${version}-fork`, 'session/fork', setup)
      assert.ok(fork.sessionId && fork.sessionId !== sessionId)
      assert.ok(hasModel(fork), `v${version} fork missing model option`)
      await rpc(child, messages, notifications, `${version}-close-fork`, 'session/close', { sessionId: fork.sessionId })
    } finally {
      if (version === 2 && process.platform !== 'win32') child.kill('SIGTERM')
      else child.stdin.end()
      assert.deepEqual(await closed, [0, null], stderr)
      const descendants = readFileSync(pids, 'utf8').trim().split('\n').flatMap(line => JSON.parse(line) as number[])
      assert.ok(descendants.length >= 2)
      for (const pid of new Set(descendants)) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'still alive: ' + pid)
    }
  }
})
