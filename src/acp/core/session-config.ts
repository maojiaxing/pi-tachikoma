import { AgentError, type AcpClient } from './contracts.ts'
import type { ConfigOption } from './events.ts'
import type { PiRpcProcess } from '../../pi-rpc/process.ts'
import { piModelsList } from '../../pi-rpc/views.ts'

export type AdvertisedModel = {
  modelId: string
  name: string
  description?: string | null
}

export const MODEL_CONFIG_ID = 'model'
export const THOUGHT_LEVEL_CONFIG_ID = 'thought_level'

async function getThinkingState(
  proc: PiRpcProcess,
  pre?: { state?: any | null }
): Promise<{
  availableModes: Array<{
    id: string
    name: string
    description?: string | null
  }>
  currentModeId: string
}> {
  const state = pre?.state ?? (await proc.getState())
  const available = await proc.getAvailableThinkingLevels()
  const current: unknown =
    state && typeof state === 'object' && 'thinkingLevel' in state ? state.thinkingLevel : undefined
  if (typeof current !== 'string' || current.length === 0 || !available.includes(current)) {
    throw new Error('pi returned a thinking level absent from available levels')
  }

  return {
    currentModeId: current,
    availableModes: available.map(id => ({
      id,
      name: `Thinking: ${id}`,
      description: null
    }))
  }
}

export async function getSessionConfiguration(
  proc: PiRpcProcess,
  pre?: { state?: any | null; availableModels?: any | null }
): Promise<{
  configOptions: ConfigOption[]
  models: {
    availableModels: AdvertisedModel[]
    currentModelId: string
  } | null
  modes: {
    availableModes: Array<{
      id: string
      name: string
      description?: string | null
    }>
    currentModeId: string
  }
}> {
  const state = pre?.state ?? (await proc.getState())
  const [models, modes] = await Promise.all([getModelState(proc, { ...pre, state }), getThinkingState(proc, { state })])

  return {
    configOptions: buildConfigOptions({ models, modes }),
    models,
    modes
  }
}

function buildConfigOptions(state: {
  models: {
    availableModels: AdvertisedModel[]
    currentModelId: string
  } | null
  modes: {
    availableModes: Array<{
      id: string
      name: string
      description?: string | null
    }>
    currentModeId: string
  }
}): ConfigOption[] {
  const configOptions: ConfigOption[] = [
    {
      type: 'select',
      configId: THOUGHT_LEVEL_CONFIG_ID,
      category: 'thought_level',
      name: 'Thinking',
      description: 'Set the reasoning effort for this session',
      currentValue: state.modes.currentModeId,
      options: state.modes.availableModes.map(mode => ({
        value: mode.id,
        name: mode.name,
        description: mode.description ?? null
      }))
    }
  ]

  if (state.models?.availableModels.length) {
    configOptions.unshift({
      type: 'select',
      configId: MODEL_CONFIG_ID,
      category: 'model',
      name: 'Model',
      description: 'Select the model for this session',
      currentValue: state.models.currentModelId,
      options: state.models.availableModels.map(model => ({
        value: model.modelId,
        name: model.name,
        description: model.description ?? null
      }))
    })
  }

  return configOptions
}

async function getModelState(
  proc: PiRpcProcess,
  pre?: { state?: any | null; availableModels?: any | null }
): Promise<{
  availableModels: AdvertisedModel[]
  currentModelId: string
} | null> {
  // Ask pi for available models.
  let availableModels: AdvertisedModel[] = []

  const data =
    pre?.availableModels ??
    (await (async () => {
      try {
        return (await proc.getAvailableModels()) as any
      } catch {
        return null
      }
    })())

  const models = piModelsList(data) as Array<Record<string, unknown>>
  availableModels = models
    .map(m => {
      const provider = String(m?.provider ?? '').trim()
      const id = String(m?.id ?? '').trim()
      if (!provider || !id) return null

      const rawName = String(m?.name ?? '').trim()
      const modelId = `${provider}/${id}`
      // Some clients reject a model option whose display name equals its id;
      // derive a distinguishable name when pi's name is missing or identical.
      const name = rawName && rawName !== id ? `${provider}/${rawName}` : `${provider} ${id}`
      return {
        modelId,
        name,
        description: null
      } satisfies AdvertisedModel
    })
    .filter(Boolean) as AdvertisedModel[]

  // Ask pi what model is currently active.
  let currentModelId: string | null = null

  const state =
    pre?.state ??
    (await (async () => {
      try {
        return (await proc.getState()) as any
      } catch {
        return null
      }
    })())

  const model = state?.model
  if (model && typeof model === 'object') {
    const provider = String((model as any).provider ?? '').trim()
    const id = String((model as any).id ?? '').trim()
    if (provider && id) currentModelId = `${provider}/${id}`
  }

  if (!availableModels.length && !currentModelId) return null

  // Fallback if current model is unknown: use first in list.
  if (!currentModelId) currentModelId = availableModels[0]?.modelId ?? 'default'

  return {
    availableModels,
    currentModelId: currentModelId ?? availableModels[0]?.modelId ?? 'default'
  }
}

export async function applyInitialConfigOptions(
  proc: PiRpcProcess,
  requested: Array<{ configId: string; type: string; value: unknown }> | undefined
): Promise<void> {
  if (!requested) return
  for (const item of requested) {
    if (item.type !== 'id' || typeof item.value !== 'string') continue
    let option = (await getSessionConfiguration(proc)).configOptions.find(candidate => candidate.configId === item.configId && candidate.type === 'select')
    if (!option?.options.some(value => value.value === item.value)) continue
    if (item.configId === MODEL_CONFIG_ID) await setSessionModel(proc, item.value)
    else if (item.configId === THOUGHT_LEVEL_CONFIG_ID) await proc.setThinkingLevel(item.value)
  }
}

export async function emitConfigOptionsUpdate(
  conn: AcpClient,
  sessionId: string,
  proc: PiRpcProcess
): Promise<ConfigOption[]> {
  const { configOptions, modes } = await getSessionConfiguration(proc)

  await conn.sessionUpdate({
    sessionId,
    update: { type: 'current_mode_update', currentModeId: modes.currentModeId }
  })
  await conn.sessionUpdate({
    sessionId,
    update: {
      type: 'config_option_update',
      configOptions
    }
  })

  return configOptions
}

export async function setSessionModel(proc: PiRpcProcess, requestedModelId: string): Promise<void> {
  // Accept either:
  //  - "provider/model" (preferred, matches how we advertise)
  //  - "model" (fallback, resolve via available models)
  let provider: string | null = null
  let modelId: string | null = null

  if (requestedModelId.includes('/')) {
    const [candidateProvider, ...rest] = requestedModelId.split('/')
    provider = candidateProvider
    modelId = rest.join('/')
  } else {
    modelId = requestedModelId
  }

  if (!provider) {
    const data = (await proc.getAvailableModels()) as any
    const models = piModelsList(data) as Array<Record<string, unknown>>
    const found = models.find(m => String(m?.id) === modelId)
    if (found) {
      provider = String(found.provider)
      modelId = String(found.id)
    }
  }

  if (!provider || !modelId) {
    throw AgentError.invalidParams(`Unknown modelId: ${requestedModelId}`)
  }

  await proc.setModel(provider, modelId)
}
