import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import * as v1 from '@agentclientprotocol/sdk/unstable'
import * as v2 from '@agentclientprotocol/sdk/experimental/v2/unstable'
import { McpClient, StreamableHttpTransport, validateMcpServerConfig } from '@earendil-works/pi-mcp'
import { connectPiAgent } from '../../src/acp/connection.ts'
import bootstrap from '../../src/acp/mcp-bootstrap.ts'
import { PiRpcProcess } from '../../src/pi-rpc/process.ts'
import { FakePiRpcProcess } from './helpers/fakes.mts'
import { startWire } from './helpers/wire.mts'

const protocol = '2026-07-28'
const declaration = { type: 'acp', name: 'editor', serverId: 'client/real' } as const
const initialize = (version: number) => version === 1 ? { protocolVersion: 1, clientCapabilities: {} }
  : { protocolVersion: 2, capabilities: {}, info: { name: 'test', version: '1' } }

type Operation = v1.McpOperationContext
type Endpoint = { url: string; headers: Record<string, string>; protocol: typeof protocol }

async function fixture(t: TestContext, version: 1 | 2) {
  const cwd = mkdtempSync(join(tmpdir(), 'acp-mcp-'))
  const env = process.env
  process.env = { ...env, PI_CODING_AGENT_DIR: cwd, PI_ACP_PI_COMMAND: join(cwd, 'no-pi') }
  const input = new TransformStream()
  const output = new TransformStream()
  const controls = {
    fail: false, beforeReady: (_proc: FakePiRpcProcess, _signal: AbortSignal) => {}, onWait: (_op: Operation) => {},
    beforeSetup: async () => {}, beforeUpdate: async (_type: string) => {}
  }
  const writer = output.writable.getWriter()
  const server = connectPiAgent({ readable: input.readable, writable: new WritableStream({
    async write(message) {
      if ('result' in message && (message.result as any)?.configOptions) await controls.beforeSetup()
      if ('method' in message && message.method === 'session/update') await controls.beforeUpdate((message.params as any).update.sessionUpdate)
      await writer.write(message)
    }
  }) })
  const provider = new v1.McpOverAcpProvider()
  const app = version === 1
    ? v1.client().onRequest(v1.methods.client.mcp.message, provider.handleRequest)
    : v2.client().onRequest(v2.methods.client.mcp.message, provider.handleRequest)
  const peer = app.connect({ readable: output.readable, writable: input.writable })
  const request = (method: string, params: unknown, options?: v1.SendRequestOptions) =>
    (peer.agent as v1.ClientContext).request<Record<string, any>>(method, params, options)
  const received: Operation[] = []
  const runtimes: Array<{ pi: McpClient; proc: FakePiRpcProcess; config: Endpoint; posts: string[]; file: string; id: string }> = []
  t.after(async () => {
    server.dispose()
    peer.close()
    await Promise.all(runtimes.map(({ pi }) => pi.close()))
    process.env = env
    rmSync(cwd, { recursive: true, force: true })
  })
  await request('initialize', initialize(version))
  const registration = provider.registerServer(peer.agent, {
    ...declaration,
    async handler(op) {
      received.push(op)
      if (op.method === 'server/discover') return { result: { supportedVersions: [protocol], capabilities: { tools: {} } } }
      if (op.method === 'tools/list') return { result: { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] } }
      if (op.params?.name === 'fail') throw new v1.McpProtocolError(-32010, 'editor failure')
      if (op.params?.name === 'wait') {
        controls.onWait(op)
        await new Promise(resolve => op.signal.addEventListener('abort', resolve, { once: true }))
        throw new Error('cancelled')
      }
      const text = `${op.sessionId}:${(op.params?.arguments as { text?: string } | undefined)?.text}`
      await op.notify('notifications/progress', { progress: 1, message: text, progressToken: (op.params?._meta as any)?.progressToken })
      return { result: { content: [{ type: 'text', text }] } }
    }
  })
  const setup = { cwd, mcpServers: [registration.declaration] }
  // Only Pi RPC process creation is substituted. Exercise the real bootstrap, client,
  // loopback HTTP transport, both SDK adapters, and provider before get_state.
  t.mock.method(PiRpcProcess, 'spawn', async ({ mcpInjection: plan, sessionPath }: Parameters<typeof PiRpcProcess.spawn>[0]) => {
    assert.ok(plan?.descriptorPath)
    const servers = new Map<string, unknown>()
    process.env.PI_ACP_MCP_DESCRIPTOR = plan.descriptorPath
    bootstrap({ registerMcpServer: (name, config) => servers.set(name, config) })
    assert.equal(process.env.PI_ACP_MCP_DESCRIPTOR, undefined)
    assert.equal(existsSync(plan.descriptorPath), false)
    if (servers.size > 1) {
      assert.deepEqual(servers.get('stdio'), { command: '/bin/echo', args: [], env: {} })
      assert.deepEqual(servers.get('Editor'), { url: 'https://example.test/mcp', headers: { X: 'literal' } })
    }
    const config = servers.get('editor') as Endpoint
    assert.equal(config.protocol, protocol)
    assert.notEqual(validateMcpServerConfig('editor', config).kind, 'invalid')
    assert.ok(!plan.redact!(JSON.stringify(config)).includes(config.url))
    assert.ok(!plan.redact!(JSON.stringify(config)).includes(config.headers.Authorization!))
    const pi = new McpClient({ name: 'pi', version: 'test', protocol: config.protocol, requestTimeoutMs: 3000 })
    const posts: string[] = []
    const id = sessionPath ? basename(sessionPath, '.jsonl') : `session-${runtimes.length}`
    const file = sessionPath ?? join(cwd, id + '.jsonl')
    if (!sessionPath) writeFileSync(file, JSON.stringify({ type: 'session', id, cwd }) + '\n')
    const proc = new FakePiRpcProcess()
    proc.getState = async () => ({ sessionId: id, sessionFile: file, thinkingLevel: 'medium', model: { provider: 'test', id: 'model' } })
    runtimes.push({ pi, proc, config, posts, file, id })
    await pi.connect(new StreamableHttpTransport({ ...config, fetch: (url, init) => {
      posts.push(JSON.parse(String(init?.body)).method)
      return fetch(url, init)
    } }))
    assert.deepEqual((await pi.listTools()).map(tool => tool.name), ['echo'])
    await assert.rejects(pi.callTool('early'), /not active/)
    if (controls.fail) throw new Error('spawn failed')
    assert.ok(plan.signal)
    await controls.beforeReady(proc, plan.signal)
    return proc
  })
  return { setup, request, runtimes, received, controls, disconnect: () => input.writable.close() }
}

for (const version of [1, 2] as const) {
  test(`v${version} validates ACP declarations before spawning`, async t => {
    const wire = await startWire()
    t.after(() => wire.server.dispose())
    const { result } = await wire.request(1, 'initialize', initialize(version)) as any
    if (version === 1) assert.equal(result.agentCapabilities.mcpCapabilities.acp, true)
    else assert.deepEqual(result.capabilities.session.mcp.acp, {})
    const spawn = t.mock.method(PiRpcProcess, 'spawn', () => { throw new Error('unexpected spawn') })
    const editor = { ...declaration, name: 'my-editor' }
    const alias = 'my_editor'
    let id = 2
    for (const mcpServers of [
      [{ ...declaration, name: ' ' }], [{ ...declaration, name: 'bad.name' }], [{ ...declaration, serverId: '' }],
      [{ ...declaration, serverId: undefined }], [declaration, declaration],
      [editor, { ...declaration, name: alias, serverId: 'other' }],
      [{ type: 'http', name: alias, url: 'https://example.test/mcp', headers: [] }, editor],
      [editor, { ...(version === 2 ? { type: 'stdio' } : {}), name: alias, command: '/bin/echo', args: [], env: [] }]
    ]) {
      const response = await wire.request(id++, 'session/new', { cwd: process.cwd(), mcpServers })
      assert.equal((response.error as any)?.code, -32602)
    }
    assert.equal(spawn.mock.callCount(), 0)
  })

  test(`v${version} Pi MCP client uses discover, list, call and progress over the official bridge`, { timeout: 10000 }, async t => {
    const { request, setup, received, runtimes, controls } = await fixture(t, version)
    const created = await request('session/new', { ...setup, mcpServers: [...setup.mcpServers,
      { ...(version === 2 ? { type: 'stdio' } : {}), name: 'stdio', command: '/bin/echo', args: [], env: [] },
      // Pi keeps the HTTP server "Editor" distinct from the ACP server "editor".
      { type: 'http', name: 'Editor', url: 'https://example.test/mcp', headers: [{ name: 'X', value: 'literal' }] }] })
    const { pi, posts, config, file } = runtimes[0]!
    assert.deepEqual(posts, ['server/discover', 'tools/list', 'tools/call'])
    assert.deepEqual(received.map(op => [op.method, op.sessionId]), [['server/discover', undefined], ['tools/list', undefined]])
    const progress: string[] = []
    const answer = await pi.callTool('echo', { text: 'ok' }, { onProgress: p => progress.push(p.message!) })
    assert.deepEqual(answer.content, [{ type: 'text', text: `${created.sessionId}:ok` }])
    assert.deepEqual(progress, [`${created.sessionId}:ok`])
    await assert.rejects(pi.callTool('fail'), { code: -32010, message: 'editor failure' })
    const abort = new AbortController()
    const cancelled = new Promise<void>(resolve => {
      controls.onWait = op => {
        op.signal.addEventListener('abort', () => resolve(), { once: true })
        abort.abort()
      }
    })
    await Promise.all([assert.rejects(pi.callTool('wait', {}, { signal: abort.signal })), cancelled])
    assert.ok(received.every(op => op.serverId === declaration.serverId && op.protocolVersion === protocol && op.toolCallId === undefined))
    assert.ok(received.slice(2).every(op => op.method === 'tools/call' && op.sessionId === created.sessionId))
    assert.equal(new Set(received.map(op => op.requestId)).size, received.length)
    assert.ok(!posts.includes('initialize'))
    const stored = JSON.stringify(created) + readFileSync(file, 'utf8') + readFileSync(join(setup.cwd, 'acp/session-map.json'), 'utf8')
    assert.ok(!stored.includes(config.url) && !stored.includes(config.headers.Authorization!))
  })

  test(`v${version} isolates concurrent bindings and revokes only the closed session`, { timeout: 10000 }, async t => {
    const { request, setup, runtimes, controls, received } = await fixture(t, version)
    const responses = await Promise.all([request('session/new', setup), request('session/new', setup)])
    const [a, b] = runtimes
    assert.ok(a && b && a.id !== b.id)
    assert.deepEqual(new Set(responses.map(r => r.sessionId)), new Set([a.id, b.id]))
    assert.ok(a.config.url !== b.config.url && a.config.headers.Authorization !== b.config.headers.Authorization)
    await Promise.all(runtimes.map(async ({ pi, id }) => {
      const progress: string[] = []
      const result = await pi.callTool('echo', { text: id }, { onProgress: p => progress.push(p.message!) })
      assert.deepEqual(progress, [`${id}:${id}`])
      assert.deepEqual(result.content, [{ type: 'text', text: `${id}:${id}` }])
    }))
    const started = new Promise<Operation>(resolve => { controls.onWait = resolve })
    const waiting = assert.rejects(a.pi.callTool('wait'))
    const op = await started
    assert.equal(op.sessionId, a.id)
    const cancelled = new Promise(resolve => op.signal.addEventListener('abort', resolve, { once: true }))
    await request('session/close', { sessionId: a.id })
    await Promise.all([waiting, cancelled])
    const count = received.length
    await assert.rejects(a.pi.listTools(), /binding closed/)
    assert.equal(received.length, count)
    await b.pi.listTools()
    assert.equal(received.at(-1)?.sessionId, b.id)
  })

  test(`v${version} rejects concurrent restores through startup, history, replay and response write`, { timeout: 10000 }, async t => {
    const { request, setup, runtimes, controls, received } = await fixture(t, version)
    const { sessionId } = await request('session/new', setup)
    await request('session/close', { sessionId })
    const restore = { ...setup, sessionId }
    const overlaps: Promise<unknown>[] = []
    const overlap = async () => {
      overlaps.push(request('session/resume', restore).catch(error => error.code))
      // The SDK serializes writes. Dispatch the request now, read its reply after unblocking.
      await setImmediate()
    }
    controls.beforeReady = async proc => {
      await overlap()
      proc.getMessages = async () => {
        await overlap()
        return { messages: [{ role: 'user', timestamp: 123, content: [{ type: 'text', text: 'history' }] }] }
      }
    }
    controls.beforeUpdate = async type => {
      if (type === (version === 1 ? 'user_message_chunk' : 'replay_complete')) await overlap()
    }
    controls.beforeSetup = async () => {
      controls.beforeSetup = async () => {}
      await overlap()
    }
    if (version === 1) await request('session/load', restore)
    else await request('session/resume', { ...restore, replayFrom: { type: 'start' } })
    assert.deepEqual(await Promise.all(overlaps), [-32602, -32602, -32602, -32602])
    await request('session/resume', restore)
    assert.equal(runtimes.length, 2)
    await runtimes[1]!.pi.callTool('echo')
    assert.equal(received.at(-1)?.sessionId, sessionId)
  })

  test(`v${version} a late cold resume failure cannot close a replacement binding`, { timeout: 10000 }, async t => {
    const { request, setup, runtimes, controls, received } = await fixture(t, version)
    const { sessionId } = await request('session/new', setup)
    await request('session/close', { sessionId })
    const restore = { ...setup, sessionId }
    let fail!: (error: Error) => void
    const reading = new Promise<void>(resolve => {
      controls.beforeReady = proc => {
        proc.getMessages = () => new Promise((_, reject) => { fail = reject; resolve() })
      }
    })
    const first = assert.rejects(request('session/resume', restore))
    await reading
    await assert.rejects(request('session/resume', restore), { code: -32602 })
    if (version === 1) await assert.rejects(request('session/load', restore), { code: -32602 })
    await request('session/close', { sessionId })
    controls.beforeReady = () => {}
    await request('session/resume', restore)
    fail(new Error('late history failure'))
    await first
    assert.equal(runtimes[1]!.proc.disposeCount, 1)
    await assert.rejects(runtimes[1]!.pi.listTools(), /binding closed/)
    assert.equal(runtimes[2]!.proc.disposeCount, 0)
    await runtimes[2]!.pi.callTool('echo')
    assert.equal(received.at(-1)?.sessionId, sessionId)
  })

  test(`v${version} active resume reuses declarations; cold resume, load and fork bind afresh`, { timeout: 10000 }, async t => {
    const { request, setup, runtimes, received } = await fixture(t, version)
    const { sessionId } = await request('session/new', setup)
    const restore = { ...setup, sessionId }
    await request('session/resume', restore)
    await assert.rejects(request('session/resume', { ...restore, mcpServers: [{ ...declaration, serverId: 'other' }] }), { code: -32602 })
    assert.equal(runtimes.length, 1)
    await runtimes[0]!.pi.listTools()
    await request('session/close', { sessionId })
    await request('session/resume', restore)
    await assert.rejects(runtimes[0]!.pi.listTools(), /binding closed/)
    await runtimes[1]!.pi.listTools()
    assert.equal(received.at(-1)?.sessionId, sessionId)
    if (version === 1) {
      await request('session/load', restore)
      await assert.rejects(runtimes[1]!.pi.listTools(), /binding closed/)
    }
    const root = runtimes.at(-1)!
    const fork = await request('session/fork', restore)
    const child = runtimes.at(-1)!
    assert.notEqual(fork.sessionId, sessionId)
    assert.equal(new Set(runtimes.map(r => r.config.url)).size, runtimes.length)
    await child.pi.callTool('echo')
    assert.equal(received.at(-1)?.sessionId, fork.sessionId)
    await request('session/close', { sessionId: fork.sessionId })
    await assert.rejects(child.pi.listTools(), /binding closed/)
    await root.pi.callTool('echo')
    assert.equal(received.at(-1)?.sessionId, sessionId)
  })
}

test('v2 cancellation during the last cold resume update returns -32800 and revokes the binding', { timeout: 10000 }, async t => {
  const { request, setup, runtimes, controls } = await fixture(t, 2)
  const { sessionId } = await request('session/new', setup)
  await request('session/close', { sessionId })
  const cancel = new AbortController()
  const revoked = new Promise<void>(resolve => {
    controls.beforeReady = (proc, signal) => signal.addEventListener('abort', () => {
      // PiRpcProcess stops on binding abort and reports the terminal event to the session.
      proc.emit({ type: 'pi_acp_process_error', message: 'pi process disposed' })
      resolve()
    }, { once: true })
  })
  controls.beforeUpdate = async type => {
    if (type !== 'state_update') return
    cancel.abort()
    await revoked
  }
  // Send $/cancel_request but keep waiting for the server's actual response.
  await assert.rejects(request('session/resume', { ...setup, sessionId }, {
    cancellationSignal: cancel.signal, stopWaitingOnCancel: false
  }), { code: -32800 })
  assert.equal(runtimes[1]!.proc.disposeCount, 1)
  assert.equal((await request('session/status', { sessionId })).status, 'saved')
  await assert.rejects(runtimes[1]!.pi.listTools(), /binding closed/)
})

test('duplicate process IDs and failed load replay do not leave a second live binding', { timeout: 10000 }, async t => {
  const { request, setup, runtimes, controls, received } = await fixture(t, 1)
  const { sessionId } = await request('session/new', setup)
  controls.beforeReady = proc => { proc.getState = async () => ({ sessionId }) }
  await assert.rejects(request('session/fork', { ...setup, sessionId }))
  assert.equal(runtimes[1]!.proc.disposeCount, 1)
  await assert.rejects(runtimes[1]!.pi.listTools(), /binding closed/)
  await runtimes[0]!.pi.listTools()
  assert.equal(received.at(-1)?.sessionId, sessionId)
  controls.beforeReady = proc => { proc.getMessages = async () => { throw new Error('failed replay') } }
  await assert.rejects(request('session/load', { ...setup, sessionId }))
  assert.equal(runtimes[2]!.proc.disposeCount, 1)
  await assert.rejects(runtimes[2]!.pi.listTools(), /binding closed/)
})

test('no tool call before the setup response is written, even after the handler returns', { timeout: 10000 }, async t => {
  const { request, setup, runtimes, controls, received } = await fixture(t, 2)
  let checked = false
  controls.beforeSetup = async () => {
    await assert.rejects(runtimes[0]!.pi.callTool('echo'), /not active/)
    checked = true
  }
  const { sessionId } = await request('session/new', setup)
  assert.ok(checked)
  await runtimes[0]!.pi.callTool('echo')
  assert.deepEqual(received.map(op => op.sessionId), [undefined, undefined, sessionId])
})

test('spawn failure, process exit and ACP EOF invalidate the corresponding endpoints', { timeout: 10000 }, async t => {
  const { request, setup, runtimes, controls, disconnect, received } = await fixture(t, 1)
  controls.fail = true
  await assert.rejects(request('session/new', setup))
  await assert.rejects(runtimes[0]!.pi.listTools(), /binding closed/)
  controls.fail = false
  await request('session/new', setup)
  runtimes[1]!.proc.emit({ type: 'pi_acp_process_error', message: 'exit' })
  await assert.rejects(runtimes[1]!.pi.listTools(), /binding closed/)
  await request('session/new', setup)
  const live = runtimes[2]!
  const disposed = new Promise<void>(resolve => { t.mock.method(live.proc, 'dispose', resolve) })
  await disconnect()
  await disposed
  await assert.rejects(fetch(live.config.url))
  assert.equal(received.length, 6)
})
