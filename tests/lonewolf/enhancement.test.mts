import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Message, ToolCall } from '@earendil-works/pi-ai'
import type { AgentSession, ExtensionCommandContextActions, ExtensionFactory, TurnEndEvent } from '@earendil-works/pi-coding-agent'
import { PiAcpSession, type PromptTurn } from '../../src/acp/core/session.ts'
import { enhancementText, validateEnhancedPrompt } from '../../src/lonewolf/enhancement.ts'
import { getHandoffRoot } from '../../src/lonewolf/lock.ts'
import { CONTINUATION_EXECUTION_GUARD, CONTINUATION_PLAN_FALLBACK, CONTINUATION_PLAN_PROMPT, ENHANCEMENT_PROMPT, EXECUTION_GUARD, renderContinuationPlanMarkdown, type ContinuationPlanInput } from '../../src/lonewolf/messages.ts'
import { CONTINUATION_PLAN_TOOL_NAME, DEFAULT_CONFIG, ENHANCEMENT_TOOL_NAME, restoreState, WRITE_HANDOFF_TOOL_NAME } from '../../src/lonewolf/state.ts'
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

async function setup(t: TestContext, reply: string | ToolCall[], persistent = false, hook?: ExtensionFactory, rawTextReply = false) {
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
  const calls: Message[][] = []
  const services = await sdk.createAgentSessionServices({
    cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR,
    settingsManager: sdk.SettingsManager.inMemory(settings),
    resourceLoaderOptions: {
      additionalExtensionPaths: [fileURLToPath(harness.copyExtension('lonewolf.ts', 'lonewolf.ts'))],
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
              ? (rawTextReply
                ? reply
                : [{ type: 'toolCall', id: 'enhance', name: ENHANCEMENT_TOOL_NAME, arguments: { prompt: reply } }])
              : reply)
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
      }), ...(hook ? [hook] : [])],
    },
  })
  const manager = persistent ? sdk.SessionManager.create(harness.directory, harness.directory) : sdk.SessionManager.inMemory(harness.directory)
  const runtime = await sdk.createAgentSessionRuntime(async options => {
    const result = await sdk.createAgentSessionFromServices({ ...options, services })
    return { ...result, services, diagnostics: services.diagnostics }
  }, { cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR, sessionManager: manager })
  const { session } = runtime
  const errors: unknown[] = []
  await session.bindExtensions({ mode: 'rpc', onError: error => errors.push(error) })
  await session.prompt('/lonewolf on')

  // Use the SDK's actual event stream and RPC preflight order, without a child process.
  const proc = new FakePiRpcProcess()
  proc.prompt = (message, _, __, ack) => new Promise((resolve, reject) => {
    void session.prompt(message, {
      source: 'rpc', preflightResult(value) { ack?.(value); resolve(value) },
    }).catch(reject)
  })
  proc.abort = () => session.abort()
  proc.getSessionStats = async () => session.getSessionStats()
  const sessionId = manager.getSessionId()
  const acp = new PiAcpSession({ sessionId, cwd: harness.directory, mcpServers: [], proc, conn: new FakeAcpClient() })
  const events: string[] = []
  session.subscribe(event => {
    if (event.type === 'agent_settled') events.push('settled')
    if (event.type === 'entry_appended' && event.entry.type === 'custom') {
      const stage = (event.entry.data as { enhancement?: { phase: string } }).enhancement
      if (stage) events.push(stage.phase)
    }
    proc.emit(JSON.parse(JSON.stringify(event)))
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
  return { acp, session, manager, events, calls, ai, hud: () => getLonewolfHudState(sessionId) }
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

test('SDK: plain-text reply still enhances gracefully when model skips the enhancement tool', async t => {
  const { session, calls, ai, hud } = await setup(t, 'plain enhanced task', false, undefined, true)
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
  const { acp, calls, hud, session, ai } = await setup(t, 'generated', false, api => {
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
  await acp.prompt('continue')
  assert.equal(calls.length, 2)
  assert.deepEqual(ai.getCurrentTools(calls[1]).map(tool => tool.name), ['read', 'bash', 'edit', 'write'])
  assert.equal(hud()?.enhancement, 'executing')
})

test('SDK: an intervening follow-up is delivered once, not mistaken for U2', async t => {
  let queued = false
  const { session, calls, hud } = await setup(t, 'generated', false, api => {
    api.on('turn_end', () => {
      if (!queued) {
        queued = true
        api.sendUserMessage('more detail', { deliverAs: 'followUp' })
      }
    })
  })
  await session.prompt('task')
  assert.deepEqual(calls.map(users), [['task'], ['task', 'more detail']])
  assert.equal(hud()?.turnCount, 1)
})

test('SDK: the execution threshold triggers handoff only after U2', async t => {
  const { session, calls, hud } = await setup(t, 'generated', false, api => {
    api.on('input', event => event.text.startsWith('[LONEWOLF HANDOFF') ? { action: 'handled' } : undefined)
  })
  await session.prompt('/lonewolf on --max-turns 1 --min-handoff-tokens 1')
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

async function runHandoffPlanningScenario(t: TestContext, continuationPlan: ContinuationPlanInput) {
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
      })],
    },
  })

  const runtime = await sdk.createAgentSessionRuntime(async options => {
    const services = await createServices()
    const result = await sdk.createAgentSessionFromServices({ ...options, services })
    return { ...result, services, diagnostics: services.diagnostics }
  }, { cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR, sessionManager: sdk.SessionManager.inMemory(harness.directory) })
  const errors: unknown[] = []
  const bind = (session: AgentSession) => session.bindExtensions({
    mode: 'print',
    onError: error => errors.push(error),
    commandContextActions: { newSession: options => runtime.newSession(options) } as ExtensionCommandContextActions,
  })
  runtime.setRebindSession(bind)
  await bind(runtime.session)

  t.after(() => {
    runtime.dispose()
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir
    if (previousOffline === undefined) delete process.env.PI_OFFLINE
    else process.env.PI_OFFLINE = previousOffline
    rmSync(getHandoffRoot(harness.directory), { recursive: true, force: true })
    harness.dispose()
    assert.deepEqual(errors, [])
  })

  await runtime.session.prompt('/lonewolf on --auto-switch off')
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
  const beforeNext = calls.length
  await runtime.session.prompt('/lonewolf next')
  await runtime.session.waitForIdle()
  return { runtime, calls, beforeNext, ai }
}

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
  assert.match(users(chain2Calls[0])[0], /## Task Checklist \(Overall Progress\)/)
  assert.match(users(chain2Calls[0])[0], /- \[x\] Map auth module layout/)
  assert.match(users(chain2Calls[0])[0], /- \[ \] Add regression tests and verify build/)
  assert.equal(users(chain2Calls[1]).length, 2)
  assert.match(users(chain2Calls[1])[0], /^\[LONEWOLF CONTINUATION — Chain #2/)
  assert.equal(users(chain2Calls[1])[1], expectedPlan)
  assert.match(expectedPlan, /\[LONEWOLF CONTINUATION ACTION PLAN\]/)
  assert.match(expectedPlan, /## 1\. Task Checklist \(Overall Progress\)/)
  assert.match(expectedPlan, /## 2\. Verify Before Editing/)
  assert.match(expectedPlan, /## 5\. Ordered Execution Steps/)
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
  assert.equal(users(chain2Calls[1])[1], CONTINUATION_PLAN_FALLBACK)
  assert.equal(chain2Calls[1].some(m => m.role === 'assistant' || m.role === 'toolResult'), false)
  assert.equal(getLonewolfHudState(runtime.session.sessionManager.getSessionId())?.turnCount, 1)
})
