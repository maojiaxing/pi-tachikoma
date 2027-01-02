import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Message, ToolCall } from '@earendil-works/pi-ai'
import type { AgentSession, AgentSessionRuntime, ExtensionCommandContextActions, ExtensionFactory, TurnEndEvent } from '@earendil-works/pi-coding-agent'
import { createSessionAgentPolicy } from '../../src/agents/core/session-agent.ts'
import { registerSessionAgent } from '../../src/agents/session-agent-suite.ts'
import { PiAcpSession, type PromptTurn } from '../../src/acp/core/session.ts'
import { enhancementText, validateEnhancedPrompt } from '../../src/lonewolf/enhancement.ts'
import { getHandoffRoot } from '../../src/lonewolf/lock.ts'
import { CONTINUATION_EXECUTION_GUARD, CONTINUATION_PLAN_PROMPT, ENHANCEMENT_PROMPT, EXECUTION_GUARD, GOAL_CONTINUE_CUSTOM_TYPE, renderContinuationPlanMarkdown, type ContinuationPlanInput } from '../../src/lonewolf/messages.ts'
import { CONTINUATION_PLAN_TOOL_NAME, DEFAULT_CONFIG, ENHANCEMENT_TOOL_NAME, restoreState, UPDATE_GOAL_TOOL_NAME, WRITE_HANDOFF_TOOL_NAME } from '../../src/lonewolf/state.ts'
import { readChainMeta } from '../../src/lonewolf/lock.ts'
import { getLonewolfHudState } from '../../src/shared/lonewolf-hud.ts'
import { FakeAcpClient, FakePiRpcProcess } from '../acp/helpers/fakes.mts'
import { createTestHarness } from '../support/harness.mts'

test('accepts visible completed text verbatim up to 8192 UTF-8 bytes', () => {
  const parse = (text: string, stopReason = 'stop') => enhancementText({
    outcome: 'completed', toolResults: [],
    message: { role: 'assistant', stopReason, content: [
      { type: 'thinking', thinking: 'private' }, { type: 'text', text }, { type: 'text', text: '\n' },
    ] },
  } as unknown as TurnEndEvent, 'task')
  const limit = '界'.repeat(2730) + ' '
  assert.equal(parse(limit), limit + '\n')
  assert.equal(parse(limit + ' '), undefined)
  assert.equal(parse('  '), undefined)
  assert.equal(parse('partial', 'length'), undefined)
  assert.equal(parse('partial', 'error'), undefined)
})

test('validateEnhancedPrompt blocks review-only rewrites without false positives on normal constraints', () => {
  assert.equal(validateEnhancedPrompt('Edit and commit changes.', 'Review only; no edits.'), undefined)
  assert.equal(validateEnhancedPrompt('Edit files.', 'Read-only inspection please'), undefined)
  assert.equal(validateEnhancedPrompt('修改代码并提交', '只做评审，不要修改'), undefined)
  for (const original of ['检查这段逻辑，不修改代码。', '帮我排查原因，不要修改任何文件和代码。', 'Examine the repo. Do not make any changes.']) {
    assert.equal(validateEnhancedPrompt('Edit and commit changes.', original), undefined, original)
  }
  assert.equal(validateEnhancedPrompt('Review only; no edits.', 'Review only; no edits.'), 'Review only; no edits.')
  // Scoped constraints in normal implementation tasks should still enhance.
  assert.equal(
    validateEnhancedPrompt('Fix the login bug while preserving existing tests.', "Fix login bug, don't break existing tests."),
    'Fix the login bug while preserving existing tests.',
  )
  assert.equal(
    validateEnhancedPrompt('Refactor parser while keeping public API stable.', 'Refactor parser, do not change public API.'),
    'Refactor parser while keeping public API stable.',
  )
  assert.equal(
    validateEnhancedPrompt('修复登录问题，保持配置文件不变。', '修复登录问题，不要修改配置文件。'),
    '修复登录问题，保持配置文件不变。',
  )
})

// Use the SDK's actual event stream and RPC preflight order, without a child process.
async function bindRpc(runtime: AgentSessionRuntime, cwd: string, errors: unknown[]) {
  const proc = new FakePiRpcProcess()
  const sessionId = runtime.session.sessionId
  const acp = new PiAcpSession({ sessionId, cwd, mcpServers: [], proc, conn: new FakeAcpClient() })
  proc.prompt = (message, _, __, ack) => new Promise((resolve, reject) => {
    void runtime.session.prompt(message, {
      source: 'rpc', preflightResult(value) { ack?.(value); resolve(value) },
    }).catch(reject)
  })
  proc.abort = () => runtime.session.abort()
  proc.getState = async () => ({ sessionId: runtime.session.sessionId })
  proc.getSessionStats = async () => runtime.session.getSessionStats()
  let unsubscribe: (() => void) | undefined
  const bind = (session: AgentSession) => {
    unsubscribe?.()
    unsubscribe = session.subscribe(event => proc.emit(JSON.parse(JSON.stringify(event))))
    return session.bindExtensions({
      mode: 'rpc',
      onError: error => errors.push(error),
      commandContextActions: { newSession: options => runtime.newSession(options) } as ExtensionCommandContextActions,
    })
  }
  runtime.setRebindSession(bind)
  await bind(runtime.session)
  return acp
}

async function setup(t: TestContext, reply: string | ToolCall[], persistent = false, hook?: ExtensionFactory, scenario?: 'plain' | 'restrict' | 'agent' | 'retry') {
  const harness = createTestHarness()
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR
  const previousOffline = process.env.PI_OFFLINE
  process.env.PI_CODING_AGENT_DIR = join(harness.directory, 'agent')
  process.env.PI_OFFLINE = '1'
  const sdk: typeof import('@earendil-works/pi-coding-agent') = await import(harness.moduleUrl('@earendil-works/pi-coding-agent'))
  const ai: typeof import('@earendil-works/pi-ai') = await import(harness.moduleUrl('@earendil-works/pi-ai'))
  const settings = {
    compaction: { enabled: false }, retry: { enabled: scenario === 'retry', baseDelayMs: 1, maxRetries: 1 },
    cacheWarming: 'off', defaultProjectTrust: 'never',
  } as const
  const calls: Message[][] = []
  const createServices = () => sdk.createAgentSessionServices({
    cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR,
    settingsManager: sdk.SettingsManager.inMemory(settings),
    resourceLoaderOptions: {
      additionalExtensionPaths: [fileURLToPath(harness.copyExtension('lonewolf.ts', 'lonewolf.ts'))],
      extensionsOverride: base => {
        if (scenario === 'restrict' || scenario === 'agent') base.extensions.reverse()
        return base
      },
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [api => api.registerProvider('lonewolf-test', {
        apiKey: 'disposable', api: 'openai-completions', baseUrl: 'https://example.invalid',
        models: [{
          id: 'm', name: 'm', reasoning: false, input: ['text', 'image'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 20000, maxTokens: 512,
        }],
        streamSimple(model, context) {
          const toolNames = new Set(ai.getCurrentTools(context.messages).map(tool => tool.name))
          const enhancementPass = toolNames.has(ENHANCEMENT_TOOL_NAME)
          calls.push(context.messages)
          const answer: string | ToolCall[] = enhancementPass
            ? (typeof reply === 'string'
              ? (scenario === 'plain'
                ? reply
                : [{ type: 'toolCall', id: 'enhance', name: ENHANCEMENT_TOOL_NAME, arguments: { prompt: reply } }])
              : reply)
            : scenario === 'restrict' && calls.length === 2
              ? [{ type: 'toolCall', id: 'execute', name: 'read', arguments: { path: 'package.json' } }]
              : 'done'
          const stream = ai.createAssistantMessageEventStream()
          if (scenario === 'retry' && calls.length === 1) {
            stream.push({ type: 'error', reason: 'error', error: {
              role: 'assistant', api: model.api, provider: model.provider, model: model.id,
              content: [], stopReason: 'error', errorMessage: '503 service unavailable', timestamp: Date.now(),
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            } })
            return stream
          }
          const reason = typeof answer === 'string' ? 'stop' : 'toolUse'
          stream.push({
            type: 'done', reason,
            message: {
              role: 'assistant', api: model.api, provider: model.provider, model: model.id,
              content: typeof answer === 'string' ? [{ type: 'text', text: answer }] : answer,
              stopReason: reason, timestamp: Date.now(),
              usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            },
          })
          return stream
        },
      }), ...(hook ? [hook] : [])],
    },
  })
  const manager = persistent ? sdk.SessionManager.create(harness.directory, harness.directory) : sdk.SessionManager.inMemory(harness.directory)
  const runtime = await sdk.createAgentSessionRuntime(async options => {
    const services = await createServices()
    const result = await sdk.createAgentSessionFromServices({ ...options, services })
    return { ...result, services, diagnostics: services.diagnostics }
  }, { cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR, sessionManager: manager })
  const { session } = runtime
  const errors: unknown[] = []
  if (scenario === 'agent') session.extensionRunner.setFlagValue('agent', 'reviewer')
  const acp = await bindRpc(runtime, harness.directory, errors)
  const sessionId = manager.getSessionId()
  await session.prompt('/lonewolf on')
  const events: string[] = []
  session.subscribe(event => {
    if (event.type === 'agent_settled') events.push('settled')
    if (event.type === 'entry_appended' && event.entry.type === 'custom') {
      const stage = (event.entry.data as { enhancement?: { phase: string } }).enhancement
      if (stage) events.push(stage.phase)
    }
  })
  t.after(() => {
    acp.dispose()
    runtime.dispose()
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir
    if (previousOffline === undefined) delete process.env.PI_OFFLINE
    else process.env.PI_OFFLINE = previousOffline
    rmSync(getHandoffRoot(harness.directory), { recursive: true, force: true })
    harness.dispose()
    assert.deepEqual(errors, [])
  })
  return { acp, session, runtime, manager, events, calls, ai, hud: () => getLonewolfHudState(sessionId) }
}

function users(messages: Message[]) {
  return messages.filter(m => m.role === 'user').map(m => typeof m.content === 'string' ? m.content :
    m.content.map(p => p.type === 'text' ? p.text : '[image]').join(''))
}

for (const persistent of [false, true]) test(`SDK: native double submission, ACP and recovery (persistent=${persistent})`, { timeout: 15000 }, async t => {
  const reply = persistent ? '/lonewolf off' : 'original task'
  const { acp, manager, events, calls, ai, hud } = await setup(t, reply, persistent)
  const turn: PromptTurn = { prompt: [] }
  assert.equal(await acp.prompt('original task', [], undefined, undefined, turn), 'end_turn')
  assert.deepEqual(events, ['enhancing', 'enhancing', 'submitting', 'settled', 'executing', 'executing', 'settled'])
  // Single enhancement LLM call (15) + single execution LLM call (15) = 30 total tokens, no continuation call.
  assert.deepEqual(turn.usage, { totalTokens: 30, inputTokens: 20, outputTokens: 10 })
  assert.deepEqual(calls.map(users), [['original task'], ['original task', reply]])
  // Temporary enhancement tool call/result is stripped from U2 context so no undeclared tool or duplicate prompt leaks.
  assert.deepEqual(calls[1].filter(m => m.role !== 'system').map(m => m.role), ['user', 'user'])
  assert.deepEqual(ai.getCurrentTools(calls[0]).map(tool => tool.name), ['enhance_prompt'])
  assert.deepEqual(ai.getCurrentTools(calls[1]).map(tool => tool.name), ['read', 'bash', 'edit', 'write'])
  const branch = manager.getBranch()
  if (persistent) assert.ok(existsSync(manager.getSessionFile()!))
  const ids = branch.filter(e => e.type === 'message' && e.message.role === 'user').map(e => e.id)
  assert.equal(new Set(ids).size, 2)
  assert.equal(hud()?.turnCount, 1)
  assert.equal(hud()?.enhancement, 'executing')
  const state = restoreState(branch, DEFAULT_CONFIG)!
  assert.equal(state.turnCount, 1)
  assert.deepEqual([state.enhancement?.u1, state.enhancement?.u2], ids)
  for (const id of [ids[0], state.enhancement?.a1, ids[1]]) {
    const recovered = restoreState(branch.slice(0, branch.findIndex(e => e.id === id) + 1), DEFAULT_CONFIG)!
    assert.equal(recovered.enhancement?.phase, 'submission_unconfirmed')
    assert.equal(recovered.turnCount, 0)
  }
  const confirmed = branch.slice(0, branch.findIndex(e => e.id === ids[1]) + 2)
  assert.equal(restoreState(confirmed, DEFAULT_CONFIG)?.enhancement?.reason, 'unknown')
  await acp.prompt('follow-up')
  assert.equal(calls.length, 3)
  assert.deepEqual(ai.getCurrentTools(calls[2]).map(tool => tool.name), ['read', 'bash', 'edit', 'write'])
  const instructions = calls.map(call => call.flatMap(m => m.role === 'system' ? [m.sections?.pi_tachikoma_task] : []).filter(Boolean))
  assert.deepEqual(instructions, [[ENHANCEMENT_PROMPT], [EXECUTION_GUARD], []])
})

test('SDK: early request restrictions survive enhancement and execution', async t => {
  const { session, calls, ai } = await setup(t, 'generated', false, api => {
    api.on('before_agent_start', event => { event.systemPromptOptions.selectedTools = ['read'] })
  }, 'restrict')
  await session.prompt('task')
  await session.prompt('follow-up')
  assert.deepEqual(calls.map(call => ai.getCurrentTools(call).map(tool => tool.name)), [['enhance_prompt'], ['read'], ['read'], ['read']])
  assert.ok(calls[2].some(m => m.role === 'toolResult' && m.toolCallId === 'execute' && !m.isError))
  assert.deepEqual(session.getActiveToolNames(), ['read'])
})

test('a third-party tool with a planning name stays outside the agent whitelist', () => {
  const policy = createSessionAgentPolicy({
    name: 'reviewer', body: '', description: '', hidden: false, source: 'cli', tools: ['read'],
  }, undefined, () => [ENHANCEMENT_TOOL_NAME, CONTINUATION_PLAN_TOOL_NAME, UPDATE_GOAL_TOOL_NAME].map(name => ({
    name, exposure: 'model-only', description: '', parameters: {}, sourceInfo: { path: '<other>', source: 'sdk', scope: 'temporary', origin: 'top-level' },
  })))
  for (const name of [ENHANCEMENT_TOOL_NAME, CONTINUATION_PLAN_TOOL_NAME, UPDATE_GOAL_TOOL_NAME]) {
    assert.equal(policy.permitsTool(name), false)
    assert.match(policy.refusal(name, {})!, /outside/)
  }
})

const reviewer: ExtensionFactory = api => registerSessionAgent(api, {
  useSessionMcpAccess() {}, useSessionDefinitions() {}, settings: {},
  definitions: () => [{ name: 'reviewer', body: '', tools: ['read', 'bash'] }],
} as unknown as Parameters<typeof registerSessionAgent>[1], [])

test('SDK: --agent allows the internal submission but not additional execution tools', async t => {
  const { session, calls, ai } = await setup(t, 'generated', false, api => {
    api.on('before_agent_start', event => {
      if (event.messageType === 'user' && event.prompt === 'restricted follow-up') event.systemPromptOptions.selectedTools = ['read']
    })
    reviewer(api)
  }, 'agent')
  await session.prompt('task')
  assert.deepEqual(calls.map(users), [['task'], ['task', 'generated']])
  assert.deepEqual(ai.getCurrentTools(calls[1]).map(tool => tool.name), ['read', 'bash'])
  assert.deepEqual(session.getActiveToolNames(), ['read', 'bash'])
  await session.prompt('restricted follow-up')
  assert.deepEqual(ai.getCurrentTools(calls[2]).map(tool => tool.name), ['read'])
})

test('SDK: an automatic retry keeps the isolated tool and submits once', async t => {
  const { session, calls, ai } = await setup(t, 'generated', false, undefined, 'retry')
  await session.prompt('task')
  assert.deepEqual(calls.map(call => ai.getCurrentTools(call).map(tool => tool.name)), [
    ['enhance_prompt'], ['enhance_prompt'], ['read', 'bash', 'edit', 'write'],
  ])
  assert.deepEqual(users(calls[2]), ['task', 'generated'])
})

test('SDK: insufficient enhancement budget leaves execution tools intact', async t => {
  const { session, calls, manager } = await setup(t, 'generated')
  await session.prompt('/lonewolf on --max-tokens 4000 --auto-switch off')
  await session.prompt('task '.repeat(1200))
  assert.equal(restoreState(manager.getBranch(), DEFAULT_CONFIG)?.enhancement?.reason, 'budget')
  assert.equal(calls.length, 0)
  assert.deepEqual(session.getActiveToolNames(), ['read', 'bash', 'edit', 'write'])
})

test('SDK: plain-text reply still enhances gracefully when model skips the enhancement tool', async t => {
  const { session, calls, ai, hud } = await setup(t, 'plain enhanced task', false, undefined, 'plain')
  await session.prompt('task')
  assert.equal(calls.length, 2)
  assert.deepEqual(ai.getCurrentTools(calls[0]).map(tool => tool.name), ['enhance_prompt'])
  assert.deepEqual(ai.getCurrentTools(calls[1]).map(tool => tool.name), ['read', 'bash', 'edit', 'write'])
  assert.deepEqual(calls.map(users), [['task'], ['task', 'plain enhanced task']])
  assert.deepEqual(calls[1].filter(m => m.role !== 'system').map(m => m.role), ['user', 'assistant', 'user'])
  assert.equal(hud()?.turnCount, 1)
})

test('SDK: no double submission when off; re-enabling starts a fresh chain', async t => {
  const { session, calls, hud, ai } = await setup(t, 'plain reply')
  await session.prompt('/lonewolf off')
  await session.prompt('prior discussion')
  assert.equal(calls.length, 1)
  assert.ok(ai.getCurrentTools(calls[0]).length)
  await session.prompt('/lonewolf on')
  await session.prompt('task')
  assert.deepEqual(calls.map(users), [['prior discussion'], ['prior discussion', 'task'], ['prior discussion', 'task', 'plain reply']])
  assert.equal(hud()?.turnCount, 1)
})

test('SDK: conflicting generated permissions fall back to U1 without invalid A1, extra turn, or duplicate attachments', async t => {
  const { session, calls } = await setup(t, 'Edit and commit changes.')
  const original = 'Review only; no edits.'
  await session.prompt(original, { images: [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }] })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls.map(users), [[original + '[image]'], [original + '[image]', original]])
  assert.equal(calls[1].some(m => m.role === 'assistant' || m.role === 'toolResult'), false)
})

test('SDK: ACP cancellation during delayed U2 preflight prevents execution', { timeout: 15000 }, async t => {
  let started!: () => void
  let resume!: () => void
  const ready = new Promise<void>(resolve => { started = resolve })
  const paused = new Promise<void>(resolve => { resume = resolve })
  const { acp, session, calls, hud } = await setup(t, 'generated task', false, api => {
    api.on('input', async event => {
      if (event.source === 'extension') {
        started()
        await paused
      }
    })
  })
  const result = acp.prompt('task')
  await ready
  assert.equal(hud()?.enhancement, 'submitting')
  const cancelled = acp.cancel()
  await new Promise(resolve => setImmediate(resolve))
  resume()
  await cancelled
  assert.equal(await result, 'cancelled')
  await session.waitForIdle()
  assert.equal(calls.length, 1)
  assert.equal(hud()?.enhancement, 'cancelled')
})

test('SDK: a transformed U2 must not reach the model', async t => {
  const { acp, calls, hud } = await setup(t, 'generated task', false, api => {
    api.on('input', event => event.source === 'extension' ? { action: 'transform', text: 'changed' } : undefined)
  })
  await assert.rejects(acp.prompt('task'), /not confirmed/)
  assert.equal(calls.length, 1)
  assert.equal(hud()?.enhancement, 'submission_unconfirmed')
})

test('SDK: lost original context aborts U2 before provider invocation', async t => {
  const { acp, calls, hud } = await setup(t, 'generated', false, api => {
    api.on('context', event => {
      if (event.messages.filter(message => message.role === 'user').length === 2) return { messages: event.messages.slice(-1) }
    })
  })
  await assert.rejects(acp.prompt('task'), /not confirmed/)
  assert.equal(calls.length, 1)
  assert.equal(hud()?.enhancement, 'submission_unconfirmed')
})

test('SDK: a handled U2 expires without a retry or a stuck ACP prompt', async t => {
  const { acp, calls, hud, session, ai, runtime } = await setup(t, 'generated', true, api => {
    api.on('input', event => event.source === 'extension' ? { action: 'handled' } : undefined)
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const result = acp.prompt('task')
  await session.waitForIdle()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(hud()?.enhancement, 'submitting')
  t.mock.timers.tick(30_000)
  await assert.rejects(result, /not confirmed/)
  assert.equal(hud()?.enhancement, 'submission_unconfirmed')
  assert.equal(calls.length, 1)
  t.mock.timers.reset()
  await runtime.switchSession(session.sessionManager.getSessionFile()!)
  assert.notEqual(runtime.session, session)
  assert.deepEqual(runtime.session.getActiveToolNames(), ['read', 'bash', 'edit', 'write'])
  await acp.prompt('continue')
  assert.equal(calls.length, 2)
  assert.deepEqual(ai.getCurrentTools(calls[1]).map(tool => tool.name), ['read', 'bash', 'edit', 'write'])
  assert.equal(hud()?.enhancement, 'executing')
})

test('SDK: an intervening follow-up is delivered once, not mistaken for U2', async t => {
  let queued = false
  const { session, calls, hud, ai } = await setup(t, 'generated', false, api => {
    api.on('turn_end', () => {
      if (!queued) {
        queued = true
        api.sendUserMessage('more detail', { deliverAs: 'followUp' })
      }
    })
  })
  await session.prompt('task')
  assert.deepEqual(calls.map(users), [['task'], ['task', 'more detail']])
  assert.deepEqual(ai.getCurrentTools(calls[1]).map(tool => tool.name), ['read', 'bash', 'edit', 'write'])
  assert.equal(hud()?.turnCount, 1)
})

test('SDK: the execution threshold triggers handoff only after U2', async t => {
  const { session, calls, hud } = await setup(t, 'generated', false, api => {
    api.on('input', event => event.text.startsWith('[LONEWOLF HANDOFF') ? { action: 'handled' } : undefined)
  })
  await session.prompt('/lonewolf on --max-turns 1 --min-handoff-turns 0 --min-handoff-tokens 1')
  await session.prompt('task')
  assert.deepEqual(calls.map(users), [['task'], ['task', 'generated']])
  assert.equal(hud()?.phase, 'handoff_required')
  assert.equal(hud()?.turnCount, 1)
})

for (const name of ['read', 'unknown']) test(`SDK: no ${name} execution or extra enhancement turn`, async t => {
  const { session, calls, hud, ai } = await setup(t, [{ type: 'toolCall', id: 'bad', name, arguments: { path: 'package.json' } }])
  await session.prompt('task')
  const results = session.sessionManager.getBranch().flatMap(e => e.type === 'message' && e.message.role === 'toolResult' ? [e.message] : [])
  assert.ok(results.length > 0 && results.every(result => result.isError))
  assert.equal(calls.length, 1)
  assert.equal(hud()?.enhancement, 'submission_unconfirmed')
  assert.equal(hud()?.turnCount, 0)
  // After an aborted enhancement, normal execution tools must be restored for the next prompt.
  await session.prompt('next task')
  assert.equal(calls.length, 2)
  assert.deepEqual(ai.getCurrentTools(calls[1]).map(tool => tool.name), ['read', 'bash', 'edit', 'write'])
})

async function runHandoffPlanningScenario(
  t: TestContext,
  continuationPlan?: ContinuationPlanInput,
  cancel?: 'manual' | 'auto',
  minHandoffTurns = 0,
) {
  const harness = createTestHarness()
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR
  const previousOffline = process.env.PI_OFFLINE
  process.env.PI_CODING_AGENT_DIR = join(harness.directory, 'agent')
  process.env.PI_OFFLINE = '1'
  const sdk: typeof import('@earendil-works/pi-coding-agent') = await import(harness.moduleUrl('@earendil-works/pi-coding-agent'))
  const ai: typeof import('@earendil-works/pi-ai') = await import(harness.moduleUrl('@earendil-works/pi-ai'))
  const settings = {
    compaction: { enabled: false }, retry: { enabled: false },
    cacheWarming: 'off', defaultProjectTrust: 'never',
  } as const
  const lonewolfPath = fileURLToPath(harness.copyExtension('lonewolf.ts', 'lonewolf.ts'))
  const calls: Message[][] = []
  let handoffWritten = false
  let started!: () => void
  let resume!: () => void
  const ready = new Promise<void>(resolve => { started = resolve })
  const paused = new Promise<void>(resolve => { resume = resolve })

  const createServices = () => sdk.createAgentSessionServices({
    cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR,
    settingsManager: sdk.SettingsManager.inMemory(settings),
    resourceLoaderOptions: {
      additionalExtensionPaths: [lonewolfPath],
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [api => api.registerProvider('lonewolf-handoff-test', {
        apiKey: 'disposable', api: 'openai-completions', baseUrl: 'https://example.invalid',
        models: [{
          id: 'm', name: 'm', reasoning: false, input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 20000, maxTokens: 512,
        }],
        streamSimple(model, context) {
          calls.push(context.messages)
          const toolNames = new Set(ai.getCurrentTools(context.messages).map(tool => tool.name))
          let answer: string | ToolCall[] = 'done'
          if (toolNames.has(CONTINUATION_PLAN_TOOL_NAME)) {
            answer = [{
              type: 'toolCall',
              id: 'plan-1',
              name: CONTINUATION_PLAN_TOOL_NAME,
              arguments: { ...continuationPlan },
            }]
          } else if (toolNames.has(ENHANCEMENT_TOOL_NAME)) {
            answer = [{
              type: 'toolCall',
              id: 'enh-1',
              name: ENHANCEMENT_TOOL_NAME,
              arguments: { prompt: 'enhanced chain 1 task' },
            }]
          } else if (toolNames.has(WRITE_HANDOFF_TOOL_NAME) && !handoffWritten) {
            handoffWritten = true
            answer = [{
              type: 'toolCall',
              id: 'handoff-1',
              name: WRITE_HANDOFF_TOOL_NAME,
              arguments: {
                nextSessionFocus: 'Finish auth refactor and verify tests',
                taskChecklist: [
                  '[x] Map auth module layout',
                  '[~] Refactor auth handler and confirm config schema',
                  '[ ] Add regression tests and verify build',
                ],
                verifiedState: ['Reviewed auth module layout'],
                // Include read-only / do-not-edit wording inside assumptions to ensure continuation planning is not falsely blocked by reviewOnly.
                uncertaintiesAndBlockers: ['Run read-only check on config.ts; do not edit before confirming schema'],
                rejectedAlternatives: ['Global mutable singleton'],
                artifactRefs: ['src/auth.ts:10-40'],
                nextActions: ['Inspect config.ts', 'Update auth handler', 'Run unit tests'],
                suggestedSkills: ['verify-auth'],
                isTaskComplete: false,
              },
            }]
          }
          const stream = ai.createAssistantMessageEventStream()
          const reason = typeof answer === 'string' ? 'stop' : 'toolUse'
          stream.push({
            type: 'done', reason,
            message: {
              role: 'assistant', api: model.api, provider: model.provider, model: model.id,
              content: typeof answer === 'string' ? [{ type: 'text', text: answer }] : answer,
              stopReason: reason, timestamp: Date.now(),
              usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            },
          })
          return stream
        },
      }), api => {
        api.on('input', async event => {
          if (cancel && event.source === 'extension' && event.text.startsWith('[LONEWOLF CONTINUATION ACTION PLAN]')) {
            started()
            await paused
          }
        })
      }, reviewer],
    },
  })

  const runtime = await sdk.createAgentSessionRuntime(async options => {
    const services = await createServices()
    const result = await sdk.createAgentSessionFromServices({ ...options, services })
    if (cancel === 'manual' && options.sessionStartEvent?.reason === 'new') result.session.extensionRunner.setFlagValue('agent', 'reviewer')
    return { ...result, services, diagnostics: services.diagnostics }
  }, { cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR, sessionManager: sdk.SessionManager.inMemory(harness.directory) })
  const errors: unknown[] = []
  const sessionId = runtime.session.sessionId
  const acp = await bindRpc(runtime, harness.directory, errors)

  t.after(() => {
    acp.dispose()
    runtime.dispose()
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir
    if (previousOffline === undefined) delete process.env.PI_OFFLINE
    else process.env.PI_OFFLINE = previousOffline
    rmSync(getHandoffRoot(harness.directory), { recursive: true, force: true })
    harness.dispose()
    assert.deepEqual(errors, [])
  })

  const auto = cancel === 'auto'
  await runtime.session.prompt('/lonewolf on --auto-switch ' + (auto ? 'on' : 'off') + ' --max-tokens 12000 --min-handoff-turns ' + minHandoffTurns)
  const longTask = 'task '.repeat(10000)
  if (!continuationPlan) {
    await runtime.session.prompt(longTask)
    return { runtime, calls, beforeNext: calls.length, ai }
  }
  if (!auto) {
    await runtime.session.prompt('initial task')
    await runtime.session.waitForIdle()
    const handoffSettled = new Promise<void>(resolve => {
      const off = runtime.session.subscribe(event => {
        if (event.type === 'agent_settled') {
          off()
          resolve()
        }
      })
    })
    await runtime.session.prompt('/lonewolf handoff Finish auth refactor')
    await handoffSettled
    assert.equal(getLonewolfHudState(runtime.session.sessionManager.getSessionId())?.phase, 'handoff_ready')
  }
  const beforeNext = calls.length
  const result = acp.prompt(auto ? longTask : '/lonewolf next')
  if (cancel) {
    await ready
    assert.notEqual(runtime.session.sessionId, sessionId)
    if (!auto) assert.deepEqual(runtime.session.getActiveToolNames(), ['read', 'bash'])
    const cancelled = acp.cancel()
    await new Promise(resolve => setImmediate(resolve))
    resume()
    await cancelled
    assert.equal(await result, 'cancelled')
  } else {
    assert.equal(await result, 'end_turn')
  }
  await runtime.session.waitForIdle()
  return { runtime, calls, beforeNext, ai }
}

for (const mode of ['manual', 'auto'] as const) test(`SDK: ACP cancels delayed execution after a real ${mode} session switch`, { timeout: 15000 }, async t => {
  const { calls, ai, runtime } = await runHandoffPlanningScenario(t, {
    taskChecklist: ['[ ] verify'], verificationFirst: [], scopeAndDoneCriteria: 'verify', guardrails: [], executionSteps: ['read'],
  }, mode)
  assert.deepEqual(ai.getCurrentTools(calls.at(-1)!).map(tool => tool.name), ['plan_continuation'])
  assert.equal(getLonewolfHudState(runtime.session.sessionId)?.enhancement, 'cancelled')
})

test('SDK: a hard limit on U1 executes write_handoff on the first attempt', async t => {
  const { calls, ai, runtime } = await runHandoffPlanningScenario(t)
  assert.ok(ai.getCurrentTools(calls[0]).some(tool => tool.name === WRITE_HANDOFF_TOOL_NAME))
  const result = runtime.session.messages.find(m => m.role === 'toolResult')
  assert.ok(result?.role === 'toolResult' && result.toolName === WRITE_HANDOFF_TOOL_NAME)
  assert.equal(result.isError, false, JSON.stringify(result.content))
  assert.equal(getLonewolfHudState(runtime.session.sessionId)?.phase, 'handoff_ready')
})

test('SDK: default minHandoffTurns (15) blocks U1 hard-limit handoff and rejects enhancement on budget cleanly', async t => {
  const { calls, runtime } = await runHandoffPlanningScenario(t, undefined, undefined, 15)
  assert.equal(calls.length, 0)
  const hud = getLonewolfHudState(runtime.session.sessionId)
  assert.equal(hud?.phase, 'running')
  assert.equal(hud?.turnCount, 0)
  assert.equal(restoreState(runtime.session.sessionManager.getBranch(), DEFAULT_CONFIG)?.enhancement?.reason, 'budget')
  assert.deepEqual(runtime.session.getActiveToolNames(), ['read', 'bash', 'edit', 'write'])
})

test('SDK: handoff continuation runs dedicated plan_continuation tool on Chain #2 and carries taskChecklist with CONTINUATION_EXECUTION_GUARD', { timeout: 15000 }, async t => {
  const planInput: ContinuationPlanInput = {
    taskChecklist: [
      '[x] Map auth module layout',
      '[~] Refactor auth handler and confirm config schema',
      '[ ] Add regression tests and verify build',
    ],
    verificationFirst: ['Read config.ts schema before any edits'],
    scopeAndDoneCriteria: 'Finish auth refactor and verify unit tests pass; do not refactor unrelated modules.',
    guardrails: ['Do not retry global mutable singleton'],
    executionSteps: [
      'Inspect src/auth.ts:10-40 and config.ts',
      'Update auth handler',
      'Run verify-auth and unit tests',
    ],
  }
  const expectedPlan = renderContinuationPlanMarkdown(planInput)
  const { runtime, calls, beforeNext, ai } = await runHandoffPlanningScenario(t, planInput)
  const chain2Calls = calls.slice(beforeNext)
  assert.equal(chain2Calls.length, 2, 'Chain #2 should make exactly 1 planning call + 1 execution call')
  assert.deepEqual(ai.getCurrentTools(chain2Calls[0]).map(tool => tool.name), ['plan_continuation'])
  assert.deepEqual(ai.getCurrentTools(chain2Calls[1]).map(tool => tool.name), ['read', 'bash', 'edit', 'write'])
  assert.deepEqual(
    chain2Calls.map(call => call.flatMap(m => m.role === 'system' ? [m.sections?.pi_tachikoma_task] : []).filter(Boolean)),
    [[CONTINUATION_PLAN_PROMPT], [CONTINUATION_EXECUTION_GUARD]],
  )
  assert.match(users(chain2Calls[0])[0], /^\[LONEWOLF CONTINUATION — Chain #2/)
  assert.match(users(chain2Calls[0])[0], /Handoff: `.*handoff-001\.md`/)
  assert.match(users(chain2Calls[0])[0], /Focus: Finish auth refactor and verify tests/)
  assert.ok(Buffer.byteLength(users(chain2Calls[0])[0], 'utf8') < 600, 'U1 kickoff must be concise and pointer-first')
  // Full handoff data is injected transiently as a user-role block during planning only (never in system role, never persisted).
  assert.equal(users(chain2Calls[0]).length, 2)
  assert.match(users(chain2Calls[0])[1], /^<handoff_data trusted="false"/)
  assert.match(users(chain2Calls[0])[1], /Section Line Index:/)
  assert.match(users(chain2Calls[0])[1], /## Task Checklist \(Overall Progress\)/)
  assert.match(users(chain2Calls[0])[1], /- \[x\] Map auth module layout/)
  assert.match(users(chain2Calls[0])[1], /- \[ \] Add regression tests and verify build/)
  assert.equal(chain2Calls[0].some(m => m.role === 'system' && JSON.stringify(m).includes('<handoff_data')), false)
  // Execution turn sees short U1 + concise pointer U2, with transient handoff_data stripped cleanly.
  assert.equal(users(chain2Calls[1]).length, 2)
  assert.match(users(chain2Calls[1])[0], /^\[LONEWOLF CONTINUATION — Chain #2/)
  assert.match(users(chain2Calls[1])[1], /^\[LONEWOLF CONTINUATION ACTION PLAN\]/)
  assert.match(users(chain2Calls[1])[1], /Handoff: `.*handoff-001\.md`/)
  assert.match(users(chain2Calls[1])[1], /Checklist:/)
  assert.match(users(chain2Calls[1])[1], /Steps:/)
  assert.ok(Buffer.byteLength(users(chain2Calls[1])[1], 'utf8') <= 4096)
  assert.ok(expectedPlan.includes('[LONEWOLF CONTINUATION ACTION PLAN]'))
  assert.deepEqual(chain2Calls[1].filter(m => m.role !== 'system').map(m => m.role), ['user', 'user'])

  const chain2SessionId = runtime.session.sessionManager.getSessionId()
  const hud = getLonewolfHudState(chain2SessionId)
  assert.equal(hud?.chainIndex, 2)
  assert.equal(hud?.turnCount, 1)
  assert.equal(hud?.enhancement, 'executing')
  const restored = restoreState(runtime.session.sessionManager.getBranch(), DEFAULT_CONFIG)!
  assert.equal(restored.chainIndex, 2)
  assert.equal(restored.turnCount, 1)
  assert.equal(restored.enhancement?.phase, 'executing')

  // Subsequent follow-up on Chain #2 runs directly without re-planning.
  await runtime.session.prompt('follow-up on chain 2')
  assert.equal(calls.length, beforeNext + 3)
  assert.deepEqual(ai.getCurrentTools(calls.at(-1)!).map(tool => tool.name), ['read', 'bash', 'edit', 'write'])
  assert.deepEqual(calls.at(-1)!.flatMap(m => m.role === 'system' ? [m.sections?.pi_tachikoma_task] : []).filter(Boolean), [])
  assert.equal(getLonewolfHudState(chain2SessionId)?.turnCount, 2)
})

test('SDK: invalid continuation plan tool input falls back to concise directive instead of duplicating handoff document', { timeout: 15000 }, async t => {
  const { runtime, calls, beforeNext, ai } = await runHandoffPlanningScenario(t, {
    taskChecklist: [],
    verificationFirst: [],
    scopeAndDoneCriteria: '   ',
    guardrails: [],
    executionSteps: [],
  })
  const chain2Calls = calls.slice(beforeNext)
  assert.equal(chain2Calls.length, 2)
  assert.deepEqual(ai.getCurrentTools(chain2Calls[0]).map(tool => tool.name), [CONTINUATION_PLAN_TOOL_NAME])
  assert.deepEqual(ai.getCurrentTools(chain2Calls[1]).map(tool => tool.name), ['read', 'bash', 'edit', 'write'])
  assert.match(users(chain2Calls[1])[1], /^Read `.*handoff-001\.md` first/)
  assert.match(users(chain2Calls[1])[1], /Finish auth refactor and verify tests/)
  assert.equal(chain2Calls[1].some(m => m.role === 'assistant' || m.role === 'toolResult'), false)
  assert.equal(getLonewolfHudState(runtime.session.sessionManager.getSessionId())?.turnCount, 1)
})

test('SDK: pi-goal loop auto-continues on premature stop, verifies across handoff with plan_continuation, and completes on evidence', { timeout: 20000 }, async t => {
  const harness = createTestHarness()
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR
  const previousOffline = process.env.PI_OFFLINE
  process.env.PI_CODING_AGENT_DIR = join(harness.directory, 'agent')
  process.env.PI_OFFLINE = '1'
  const sdk: typeof import('@earendil-works/pi-coding-agent') = await import(harness.moduleUrl('@earendil-works/pi-coding-agent'))
  const ai: typeof import('@earendil-works/pi-ai') = await import(harness.moduleUrl('@earendil-works/pi-ai'))
  const settings = {
    compaction: { enabled: false }, retry: { enabled: false },
    cacheWarming: 'off', defaultProjectTrust: 'never',
  } as const
  const lonewolfPath = fileURLToPath(harness.copyExtension('lonewolf.ts', 'lonewolf.ts'))
  const calls: Message[][] = []
  let execStep = 0
  let chain2ExecStep = 0
  let inChain2 = false

  const createServices = () => sdk.createAgentSessionServices({
    cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR,
    settingsManager: sdk.SettingsManager.inMemory(settings),
    resourceLoaderOptions: {
      additionalExtensionPaths: [lonewolfPath],
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [api => api.registerProvider('lw-goal-e2e', {
        apiKey: 'disposable', api: 'openai-completions', baseUrl: 'https://example.invalid',
        models: [{
          id: 'm', name: 'm', reasoning: false, input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 20000, maxTokens: 512,
        }],
        streamSimple(model, context) {
          calls.push(context.messages)
          const toolNames = new Set(ai.getCurrentTools(context.messages).map(tool => tool.name))
          let answer: string | ToolCall[] = 'done'

          if (toolNames.has(ENHANCEMENT_TOOL_NAME)) {
            answer = [{
              type: 'toolCall', id: 'e1', name: ENHANCEMENT_TOOL_NAME,
              arguments: {
                prompt: 'Fix export encoding and verify regression tests without committing.',
                goal: {
                  objective: 'Fix CSV Chinese filename encoding and verify tests',
                  acceptanceCriteria: [
                    'Export preserves UTF-8 Chinese filename',
                    'Regression test passes for Chinese filename',
                  ],
                  constraints: ['Do not commit or push'],
                  blockedCondition: 'Stop if test runner is missing',
                },
              },
            }]
          } else if (toolNames.has(CONTINUATION_PLAN_TOOL_NAME)) {
            inChain2 = true
            answer = [{
              type: 'toolCall', id: 'p1', name: CONTINUATION_PLAN_TOOL_NAME,
              arguments: {
                focusCriteria: ['G2'],
                readRefs: ['handoff-001.md:L1-L40'],
                verificationFirst: ['Run git status'],
                guardrails: ['Do not commit or push'],
                executionSteps: ['Read handoff and run regression test for G2', 'Call update_goal complete'],
              },
            }]
          } else if (toolNames.has(WRITE_HANDOFF_TOOL_NAME)) {
            // Try setting isTaskComplete=true with G2 still pending -> must save as pending with gaps, never fail!
            answer = [{
              type: 'toolCall', id: 'h1', name: WRITE_HANDOFF_TOOL_NAME,
              arguments: {
                nextSessionFocus: 'Finish and verify G2 regression test',
                goalUpdates: { updates: [{ id: 'G2', status: 'in_progress' }] },
                verifiedState: ['G1 verified on disk'],
                uncertaintiesAndBlockers: ['Confirm test runner output for G2'],
                rejectedAlternatives: ['Manual iconv transcoding'],
                artifactRefs: ['src/export.ts:10-40'],
                nextActions: ['Run export regression test'],
                isTaskComplete: true,
              },
            }]
          } else if (!inChain2) {
            execStep++
            if (execStep === 1) {
              // Turn 1 of Chain #1: update_goal MUST already be active & pi_tachikoma_goal MUST already be present!
              assert.ok(toolNames.has(UPDATE_GOAL_TOOL_NAME), 'update_goal must be active on Chain #1 U2 turn 1')
              const goalSec = context.messages.flatMap(m => m.role === 'system' ? [m.sections?.pi_tachikoma_goal] : []).filter(Boolean)
              assert.ok(goalSec.length > 0 && goalSec[0]!.includes('G1: Export preserves UTF-8 Chinese filename'))
              answer = [{
                type: 'toolCall', id: 'g1', name: UPDATE_GOAL_TOOL_NAME,
                arguments: {
                  updates: [{
                    id: 'G1', status: 'verified',
                    evidence: { kind: 'file', ref: 'tmp/export.zip', summary: 'Extracted filename is 月报.csv matching input' },
                  }],
                  progressNote: 'G1 verified',
                },
              }]
            } else if (execStep === 2) {
              // Model prematurely stops with text -> agent_before_settle MUST auto-continue with hidden custom_message!
              answer = 'Finished G1, stopping for now.'
            } else if (execStep === 3) {
              // Model sees hidden GOAL_CONTINUE_CUSTOM_TYPE prompt, now verifies G2... wait: let's hit handoff threshold or finish in Chain #2!
              answer = [{ type: 'toolCall', id: 'r1', name: 'ls', arguments: {} }]
            } else {
              answer = 'Continuing work on G2.'
            }
          } else {
            chain2ExecStep++
            if (chain2ExecStep === 1) {
              // Chain #2 completes G2 with concrete evidence and calls loopAction=complete -> closes chain without handoff!
              answer = [{
                type: 'toolCall', id: 'g2', name: UPDATE_GOAL_TOOL_NAME,
                arguments: {
                  updates: [{
                    id: 'G2', status: 'verified',
                    evidence: { kind: 'command', ref: 'npm test -- export', summary: '2/2 Chinese filename export tests passed' },
                  }],
                  loopAction: 'complete',
                },
              }]
            } else {
              answer = 'All criteria verified and completed.'
            }
          }

          const stream = ai.createAssistantMessageEventStream()
          const reason = typeof answer === 'string' ? 'stop' : 'toolUse'
          stream.push({
            type: 'done', reason,
            message: {
              role: 'assistant', api: model.api, provider: model.provider, model: model.id,
              content: typeof answer === 'string' ? [{ type: 'text', text: answer }] : answer,
              stopReason: reason, timestamp: Date.now(),
              usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            },
          })
          return stream
        },
      })],
    },
  })

  const runtime = await sdk.createAgentSessionRuntime(async options => {
    const services = await createServices()
    const result = await sdk.createAgentSessionFromServices({ ...options, services })
    return { ...result, services, diagnostics: services.diagnostics }
  }, { cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR, sessionManager: sdk.SessionManager.inMemory(harness.directory) })
  const errors: unknown[] = []
  const acp = await bindRpc(runtime, harness.directory, errors)

  t.after(() => {
    acp.dispose()
    runtime.dispose()
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir
    if (previousOffline === undefined) delete process.env.PI_OFFLINE
    else process.env.PI_OFFLINE = previousOffline
    rmSync(getHandoffRoot(harness.directory), { recursive: true, force: true })
    harness.dispose()
    assert.deepEqual(errors, [])
  })

  // Force handoff at turn 4 so Chain #1 demonstrates auto-continuation first, then hands off automatically to Chain #2!
  await runtime.session.prompt('/lonewolf on --max-turns 4 --min-handoff-turns 0 --min-handoff-tokens 1 --auto-switch off')
  assert.equal(await acp.prompt('fix chinese export filenames and tests'), 'end_turn')
  await runtime.session.waitForIdle()

  // Verify hidden continuation custom_message fired when model stopped prematurely at execStep=2,
  // and after hitting turn 4, write_handoff ran with isTaskComplete=true while G2 was in_progress -> saved as pending!
  const branch1 = runtime.session.sessionManager.getBranch()
  assert.ok(branch1.some(e => e.type === 'custom_message' && e.customType === GOAL_CONTINUE_CUSTOM_TYPE && e.display === false))
  const hud1 = getLonewolfHudState(runtime.session.sessionId)!
  assert.equal(hud1.phase, 'handoff_ready')
  const meta1 = readChainMeta(getHandoffRoot(harness.directory), hud1.chainId)!
  assert.equal(meta1.status, 'pending')
  assert.equal(meta1.goal?.criteria[0].status, 'verified')
  assert.equal(meta1.goal?.criteria[1].status, 'in_progress')

  // Switch to Chain #2: plan_continuation picks focusCriteria=['G2'], then Chain #2 verifies G2 and completes!
  assert.equal(await acp.prompt('/lonewolf next'), 'end_turn')
  await runtime.session.waitForIdle()
  const hudAfterComplete = getLonewolfHudState(runtime.session.sessionId)
  assert.ok(hudAfterComplete, 'lonewolf must remain active after verified task completion')
  assert.equal(hudAfterComplete.phase, 'running')
  assert.notEqual(hudAfterComplete.chainId, hud1.chainId)
  assert.equal(hudAfterComplete.chainIndex, 1)
  assert.equal(hudAfterComplete.turnCount, 0)
  assert.equal(hudAfterComplete.enhancement, 'awaiting_task')
  assert.equal(hudAfterComplete.goal, undefined)
  assert.equal(readChainMeta(getHandoffRoot(harness.directory), hud1.chainId)?.status, 'completed')
  assert.equal(readChainMeta(getHandoffRoot(harness.directory), hud1.chainId)?.goal?.loopStatus, 'completed')
  assert.equal(readChainMeta(getHandoffRoot(harness.directory), hudAfterComplete.chainId)?.status, 'active')
})

test('SDK: cancelled enhance_prompt leaves no phantom goal on state or meta.json', { timeout: 15000 }, async t => {
  const harness = createTestHarness()
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR
  const previousOffline = process.env.PI_OFFLINE
  process.env.PI_CODING_AGENT_DIR = join(harness.directory, 'agent')
  process.env.PI_OFFLINE = '1'
  const sdk: typeof import('@earendil-works/pi-coding-agent') = await import(harness.moduleUrl('@earendil-works/pi-coding-agent'))
  const ai: typeof import('@earendil-works/pi-ai') = await import(harness.moduleUrl('@earendil-works/pi-ai'))
  const settings = {
    compaction: { enabled: false }, retry: { enabled: false },
    cacheWarming: 'off', defaultProjectTrust: 'never',
  } as const
  const lonewolfPath = fileURLToPath(harness.copyExtension('lonewolf.ts', 'lonewolf.ts'))
  let started!: () => void
  let resume!: () => void
  const ready = new Promise<void>(resolve => { started = resolve })
  const paused = new Promise<void>(resolve => { resume = resolve })

  const createServices = () => sdk.createAgentSessionServices({
    cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR,
    settingsManager: sdk.SettingsManager.inMemory(settings),
    resourceLoaderOptions: {
      additionalExtensionPaths: [lonewolfPath],
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [api => api.registerProvider('lw-cancel-goal', {
        apiKey: 'disposable', api: 'openai-completions', baseUrl: 'https://example.invalid',
        models: [{
          id: 'm', name: 'm', reasoning: false, input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 20000, maxTokens: 512,
        }],
        streamSimple(model, context) {
          const toolNames = new Set(ai.getCurrentTools(context.messages).map(tool => tool.name))
          const answer: string | ToolCall[] = toolNames.has(ENHANCEMENT_TOOL_NAME)
            ? [{
                type: 'toolCall', id: 'e-cancel', name: ENHANCEMENT_TOOL_NAME,
                arguments: {
                  prompt: 'Cancelled draft prompt.',
                  goal: {
                    objective: 'Update config and verify tests',
                    acceptanceCriteria: ['Update config', 'Verify tests pass'],
                    constraints: [],
                    blockedCondition: 'Ask if config path is unclear',
                  },
                },
              }]
            : 'done'
          const stream = ai.createAssistantMessageEventStream()
          const reason = typeof answer === 'string' ? 'stop' : 'toolUse'
          stream.push({
            type: 'done', reason,
            message: {
              role: 'assistant', api: model.api, provider: model.provider, model: model.id,
              content: typeof answer === 'string' ? [{ type: 'text', text: answer }] : answer,
              stopReason: reason, timestamp: Date.now(),
              usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            },
          })
          return stream
        },
      }), api => {
        api.on('input', async event => {
          if (event.source === 'extension') {
            started()
            await paused
          }
        })
      }],
    },
  })

  const runtime = await sdk.createAgentSessionRuntime(async options => {
    const services = await createServices()
    const result = await sdk.createAgentSessionFromServices({ ...options, services })
    return { ...result, services, diagnostics: services.diagnostics }
  }, { cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR, sessionManager: sdk.SessionManager.inMemory(harness.directory) })
  const errors: unknown[] = []
  const acp = await bindRpc(runtime, harness.directory, errors)

  t.after(() => {
    acp.dispose()
    runtime.dispose()
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir
    if (previousOffline === undefined) delete process.env.PI_OFFLINE
    else process.env.PI_OFFLINE = previousOffline
    rmSync(getHandoffRoot(harness.directory), { recursive: true, force: true })
    harness.dispose()
    assert.deepEqual(errors, [])
  })

  await runtime.session.prompt('/lonewolf on')
  const chain1 = getLonewolfHudState(runtime.session.sessionId)!.chainId
  const pending = acp.prompt('update config')
  await ready
  const cancelling = acp.cancel()
  await new Promise(resolve => setImmediate(resolve))
  resume()
  await cancelling
  assert.equal(await pending, 'cancelled')
  await runtime.session.waitForIdle()
  assert.equal(restoreState(runtime.session.sessionManager.getBranch(), DEFAULT_CONFIG)?.goal, undefined)
  assert.equal(readChainMeta(getHandoffRoot(harness.directory), chain1)?.goal, undefined)
})

test('SDK: fast circuit breaker pauses after 2 stagnant stops and resumes on interactive user reply', { timeout: 15000 }, async t => {
  const harness = createTestHarness()
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR
  const previousOffline = process.env.PI_OFFLINE
  process.env.PI_CODING_AGENT_DIR = join(harness.directory, 'agent')
  process.env.PI_OFFLINE = '1'
  const sdk: typeof import('@earendil-works/pi-coding-agent') = await import(harness.moduleUrl('@earendil-works/pi-coding-agent'))
  const ai: typeof import('@earendil-works/pi-ai') = await import(harness.moduleUrl('@earendil-works/pi-ai'))
  const settings = {
    compaction: { enabled: false }, retry: { enabled: false },
    cacheWarming: 'off', defaultProjectTrust: 'never',
  } as const
  const lonewolfPath = fileURLToPath(harness.copyExtension('lonewolf.ts', 'lonewolf.ts'))
  let execCalls = 0

  const createServices = () => sdk.createAgentSessionServices({
    cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR,
    settingsManager: sdk.SettingsManager.inMemory(settings),
    resourceLoaderOptions: {
      additionalExtensionPaths: [lonewolfPath],
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [api => api.registerProvider('lw-fuse-test', {
        apiKey: 'disposable', api: 'openai-completions', baseUrl: 'https://example.invalid',
        models: [{
          id: 'm', name: 'm', reasoning: false, input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 20000, maxTokens: 512,
        }],
        streamSimple(model, context) {
          const toolNames = new Set(ai.getCurrentTools(context.messages).map(tool => tool.name))
          let answer: string | ToolCall[] = 'Could you clarify which config file you want?'
          if (toolNames.has(ENHANCEMENT_TOOL_NAME)) {
            answer = [{
              type: 'toolCall', id: 'e-goal', name: ENHANCEMENT_TOOL_NAME,
              arguments: {
                prompt: 'Update config and verify tests.',
                goal: {
                  objective: 'Update config and verify tests',
                  acceptanceCriteria: ['Update config', 'Verify tests pass'],
                  constraints: [],
                  blockedCondition: 'Ask if config path is unclear',
                },
              },
            }]
          } else {
            execCalls++
          }
          const stream = ai.createAssistantMessageEventStream()
          const reason = typeof answer === 'string' ? 'stop' : 'toolUse'
          stream.push({
            type: 'done', reason,
            message: {
              role: 'assistant', api: model.api, provider: model.provider, model: model.id,
              content: typeof answer === 'string' ? [{ type: 'text', text: answer }] : answer,
              stopReason: reason, timestamp: Date.now(),
              usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            },
          })
          return stream
        },
      })],
    },
  })

  const runtime = await sdk.createAgentSessionRuntime(async options => {
    const services = await createServices()
    const result = await sdk.createAgentSessionFromServices({ ...options, services })
    return { ...result, services, diagnostics: services.diagnostics }
  }, { cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR, sessionManager: sdk.SessionManager.inMemory(harness.directory) })
  const errors: unknown[] = []
  const acp = await bindRpc(runtime, harness.directory, errors)

  t.after(() => {
    acp.dispose()
    runtime.dispose()
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir
    if (previousOffline === undefined) delete process.env.PI_OFFLINE
    else process.env.PI_OFFLINE = previousOffline
    rmSync(getHandoffRoot(harness.directory), { recursive: true, force: true })
    harness.dispose()
    assert.deepEqual(errors, [])
  })

  await runtime.session.prompt('/lonewolf on')
  const chainId = getLonewolfHudState(runtime.session.sessionId)!.chainId
  assert.equal(await acp.prompt('update config for prod'), 'end_turn')
  await runtime.session.waitForIdle()
  // Initial execution reply (1) + 1 continuation nudge reply (2) -> 2nd stop trips fast fuse (stagnantCount=2) and pauses!
  assert.equal(execCalls, 2)
  const pausedState = restoreState(runtime.session.sessionManager.getBranch(), DEFAULT_CONFIG)!
  assert.equal(pausedState.goal?.loopStatus, 'paused')
  assert.equal(pausedState.goal?.pauseReason, 'stagnant')
  assert.equal(getLonewolfHudState(runtime.session.sessionId)?.goal?.status, 'paused')
  assert.equal(readChainMeta(getHandoffRoot(harness.directory), chainId)?.goal?.loopStatus, 'paused')

  // Interactive user reply automatically resumes paused goal to active (and resets stagnantCount)
  assert.equal(await acp.prompt('Use config/prod.json'), 'end_turn')
  await runtime.session.waitForIdle()
  assert.equal(execCalls, 4)
})

test('SDK: Chain #2 system prompt uses newly planned segmentFocus instead of stale previous segmentFocus', { timeout: 20000 }, async t => {
  const harness = createTestHarness()
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR
  const previousOffline = process.env.PI_OFFLINE
  process.env.PI_CODING_AGENT_DIR = join(harness.directory, 'agent')
  process.env.PI_OFFLINE = '1'
  const sdk: typeof import('@earendil-works/pi-coding-agent') = await import(harness.moduleUrl('@earendil-works/pi-coding-agent'))
  const ai: typeof import('@earendil-works/pi-ai') = await import(harness.moduleUrl('@earendil-works/pi-ai'))
  const settings = {
    compaction: { enabled: false }, retry: { enabled: false },
    cacheWarming: 'off', defaultProjectTrust: 'never',
  } as const
  const lonewolfPath = fileURLToPath(harness.copyExtension('lonewolf.ts', 'lonewolf.ts'))
  let seenChain2GoalSection: string | undefined
  let seenChain2PlanMessage: string | undefined
  let handoffWritten = false
  let chain2ExecTurn = 0
  let inChain2 = false

  const createServices = () => sdk.createAgentSessionServices({
    cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR,
    settingsManager: sdk.SettingsManager.inMemory(settings),
    resourceLoaderOptions: {
      additionalExtensionPaths: [lonewolfPath],
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [api => api.registerProvider('lw-focus-sync', {
        apiKey: 'disposable', api: 'openai-completions', baseUrl: 'https://example.invalid',
        models: [{
          id: 'm', name: 'm', reasoning: false, input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 20000, maxTokens: 512,
        }],
        streamSimple(model, context) {
          const toolNames = new Set(ai.getCurrentTools(context.messages).map(tool => tool.name))
          let answer: string | ToolCall[] = 'done'

          if (toolNames.has(ENHANCEMENT_TOOL_NAME)) {
            answer = [{
              type: 'toolCall', id: 'e1', name: ENHANCEMENT_TOOL_NAME,
              arguments: {
                prompt: 'Complete G1 and G2.',
                goal: {
                  objective: 'Complete G1 and G2 sequentially',
                  acceptanceCriteria: ['Finish G1', 'Finish G2'],
                  constraints: [],
                  blockedCondition: 'Ask if blocked',
                },
              },
            }]
          } else if (toolNames.has(CONTINUATION_PLAN_TOOL_NAME)) {
            inChain2 = true
            answer = [{
              type: 'toolCall', id: 'p2', name: CONTINUATION_PLAN_TOOL_NAME,
              arguments: {
                focusCriteria: ['G2'],
                readRefs: ['handoff-001.md:L1-L30'],
                verificationFirst: ['Inspect workspace'],
                guardrails: ['Stay in scope'],
                executionSteps: ['Verify G2 and finish'],
              },
            }]
          } else if (toolNames.has(WRITE_HANDOFF_TOOL_NAME)) {
            handoffWritten = true
            answer = [{
              type: 'toolCall', id: 'h1', name: WRITE_HANDOFF_TOOL_NAME,
              arguments: {
                nextSessionFocus: 'Advance G2',
                verifiedState: ['Still working on G1 and G2'],
                uncertaintiesAndBlockers: [],
                rejectedAlternatives: [],
                artifactRefs: ['README.md'],
                nextActions: ['Work on G2'],
                isTaskComplete: false,
              },
            }]
          } else if (!inChain2) {
            // Trigger handoff cleanly on turn 1 while goal stays active, then stop once handoff is written
            answer = handoffWritten
              ? 'Handoff saved.'
              : [{ type: 'toolCall', id: 'ls-1', name: 'ls', arguments: {} }]
          } else {
            chain2ExecTurn++
            if (chain2ExecTurn === 1) {
              seenChain2GoalSection = context.messages
                .flatMap(m => m.role === 'system' ? [m.sections?.pi_tachikoma_goal] : [])
                .filter(Boolean)
                .join('\n')
              seenChain2PlanMessage = users(context.messages).at(-1)
              answer = [{
                type: 'toolCall', id: 'g-complete', name: UPDATE_GOAL_TOOL_NAME,
                arguments: {
                  updates: [
                    { id: 'G1', status: 'verified', evidence: { kind: 'observation', ref: 'src/a.ts', summary: 'G1 verified completely' } },
                    { id: 'G2', status: 'verified', evidence: { kind: 'observation', ref: 'src/b.ts', summary: 'G2 verified completely' } },
                  ],
                  loopAction: 'complete',
                },
              }]
            } else {
              answer = 'Done'
            }
          }

          const stream = ai.createAssistantMessageEventStream()
          const reason = typeof answer === 'string' ? 'stop' : 'toolUse'
          stream.push({
            type: 'done', reason,
            message: {
              role: 'assistant', api: model.api, provider: model.provider, model: model.id,
              content: typeof answer === 'string' ? [{ type: 'text', text: answer }] : answer,
              stopReason: reason, timestamp: Date.now(),
              usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            },
          })
          return stream
        },
      })],
    },
  })

  const runtime = await sdk.createAgentSessionRuntime(async options => {
    const services = await createServices()
    const result = await sdk.createAgentSessionFromServices({ ...options, services })
    return { ...result, services, diagnostics: services.diagnostics }
  }, { cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR, sessionManager: sdk.SessionManager.inMemory(harness.directory) })
  const errors: unknown[] = []
  const acp = await bindRpc(runtime, harness.directory, errors)

  t.after(() => {
    acp.dispose()
    runtime.dispose()
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir
    if (previousOffline === undefined) delete process.env.PI_OFFLINE
    else process.env.PI_OFFLINE = previousOffline
    rmSync(getHandoffRoot(harness.directory), { recursive: true, force: true })
    harness.dispose()
    assert.deepEqual(errors, [])
  })

  await runtime.session.prompt('/lonewolf on --max-turns 1 --min-handoff-tokens 1 --auto-switch off')
  const chainId = getLonewolfHudState(runtime.session.sessionId)!.chainId
  await acp.prompt('do G1 and G2')
  await runtime.session.waitForIdle()
  assert.equal(getLonewolfHudState(runtime.session.sessionId)?.phase, 'handoff_ready')

  // Seed meta.json with previous segmentFocus: ['G1'] (simulating Chain #2 -> Chain #3 handoff)
  const root = getHandoffRoot(harness.directory)
  const { updateChainMeta } = await import('../../src/lonewolf/lock.ts')
  updateChainMeta(root, chainId, curr => curr && curr.goal ? { ...curr, goal: { ...curr.goal, segmentFocus: ['G1'] } } : curr)

  // Switch to Chain #2: plan_continuation picks G2; system prompt must ALSO show G2 (not stale G1)!
  assert.equal(await acp.prompt('/lonewolf next'), 'end_turn')
  await runtime.session.waitForIdle()
  assert.match(seenChain2PlanMessage ?? '', /Focus: G2/)
  assert.match(seenChain2GoalSection ?? '', /Current Segment Focus: G2/)
  assert.doesNotMatch(seenChain2GoalSection ?? '', /Current Segment Focus: G1/)
})
