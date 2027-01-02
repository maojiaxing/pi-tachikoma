import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { getPiAgentDir } from './paths.ts'
import { getPiCommand, resolveWindowsLauncher } from '../../pi-rpc/command.ts'
import { getPiChildEnv } from '../../pi-rpc/environment.ts'
import type { ConfigOption } from './events.ts'

const execFileAsync = promisify(execFile)
const MAX_CACHED_CATALOGS = 64
const catalogs = new Map<string, { stamp: string; pending: Promise<{ models: Model[]; defaultOptions: ConfigOption[] }> }>()
const exactThinking = new Map<string, Map<string, string[]>>()

type Model = { provider: string; id: string; name: string; thinking: string; levels?: string[] }
const levelOrder = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

function readJson(path: string): any {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null }
}

function thinkingLevelMap(model: Model): Record<string, unknown> | undefined {
  const agentDir = getPiAgentDir()
  const roots = [readJson(join(agentDir, 'models-store.json')), readJson(join(agentDir, 'models.json'))]
  for (const root of roots) {
    const provider = root?.providers?.[model.provider] ?? root?.[model.provider]
    const candidates = [
      ...(Array.isArray(provider?.models) ? provider.models.filter((item: any) => item?.id === model.id) : []),
      provider?.modelOverrides?.[model.id], root?.models?.[model.provider]?.[model.id]
    ]
    for (const candidate of candidates) {
      if (candidate?.thinkingLevelMap && typeof candidate.thinkingLevelMap === 'object') return candidate.thinkingLevelMap
    }
  }
  return undefined
}

function applyStaticThinking(model: Model): Model {
  if (model.thinking !== 'yes') return { ...model, levels: ['off'] }
  const map = thinkingLevelMap(model)
  const levels = map
    ? levelOrder.filter(level => level === 'off' || (level === 'xhigh' || level === 'max' ? map[level] !== undefined : map[level] !== null))
    : ['off', 'minimal', 'low', 'medium', 'high']
  return { ...model, levels }
}
function parseModels(output: string): Model[] {
  return output.split(/\r?\n/).flatMap(line => {
    const columns = line.trim().split(/\s{2,}/)
    if (columns[0] === 'provider' || columns.length < 5) return []
    const [provider, id, , , thinking] = columns
    if (!provider || !id || !['yes', 'no'].includes(thinking ?? '')) return []
    return [{ provider, id, name: `${provider} ${id}`, thinking: thinking === 'yes' ? 'yes' : 'no' }]
  })
}

async function listModels(cwd: string): Promise<Model[]> {
  const cmd = getPiCommand(process.env.PI_ACP_PI_COMMAND)
  const launcher = resolveWindowsLauncher(cmd, cwd)
  const file = launcher?.command ?? cmd
  const args = [...(launcher?.args ?? []), '--list-models']
  const { stdout } = await execFileAsync(file, args, {
    cwd, env: getPiChildEnv(), windowsHide: true, timeout: 30_000,
    ...(process.platform === 'win32' && !launcher && /\.(cmd|bat)$/i.test(cmd) ? { shell: true } : {})
  })
  return parseModels(stdout).map(applyStaticThinking)
}

function configStamp(agentDir: string, cwd: string): string {
  const paths = [
    join(agentDir, 'models.json'),
    join(agentDir, 'models-store.json'),
    join(agentDir, 'settings.json'),
    resolve(cwd, '.pi', 'settings.json')
  ]
  return paths.map(path => {
    const stat = statSync(path, { throwIfNoEntry: false })
    return stat ? `${stat.mtimeMs}:${stat.size}` : '0'
  }).join('|')
}

function withThinkingLevels(options: ConfigOption[], levels: string[]): ConfigOption[] {
  const thinking = options.find(option => option.configId === 'thought_level')
  if (!thinking) return options
  const selected = thinking.currentValue
  return options.map(option => option.configId !== 'thought_level' ? option : {
    ...option,
    currentValue: levels.includes(selected) ? selected : levels[0] ?? 'off',
    options: levels.map(value => ({ value, name: `Thinking: ${value}` }))
  })
}

export async function getModelCatalog(cwd: string, modelId?: string): Promise<ConfigOption[]> {
  const agentDir = getPiAgentDir()
  const key = `${agentDir}\0${process.env.PI_ACP_PI_COMMAND ?? ''}\0${cwd}`
  const stamp = configStamp(agentDir, cwd)
  let entry = catalogs.get(key)
  if (!entry || entry.stamp !== stamp) {
    const pending = listModels(cwd).then(models => {
      const defaultOptions: ConfigOption[] = []
      if (models.length) defaultOptions.push({
        type: 'select', configId: 'model', category: 'model', name: 'Model',
        currentValue: `${models[0]!.provider}/${models[0]!.id}`,
        options: models.map(model => ({ value: `${model.provider}/${model.id}`, name: `${model.provider} ${model.id}` }))
      })
      defaultOptions.push({
        type: 'select', configId: 'thought_level', category: 'thought_level', name: 'Thinking',
        currentValue: models[0]?.levels?.includes('medium') ? 'medium' : 'off',
        options: (models[0]?.levels ?? ['off']).map(value => ({ value, name: `Thinking: ${value}` }))
      })
      return { models, defaultOptions }
    }).catch(error => {
      if (catalogs.get(key)?.pending === pending) catalogs.delete(key)
      throw error
    })
    if (!catalogs.has(key) && catalogs.size >= MAX_CACHED_CATALOGS) catalogs.delete(catalogs.keys().next().value!)
    entry = { stamp, pending }
    catalogs.set(key, entry)
  }
  const { models, defaultOptions } = await entry.pending
  if (!modelId) return defaultOptions
  const exact = exactThinking.get(key)?.get(modelId)
  if (exact) return withThinkingLevels(defaultOptions, exact)
  const matched = models.find(model => `${model.provider}/${model.id}` === modelId)
  if (!matched?.levels) return defaultOptions
  return withThinkingLevels(defaultOptions, matched.levels)
}

export function recordExactThinking(cwd: string, modelId: string, levels: string[]): void {
  const key = `${getPiAgentDir()}\0${process.env.PI_ACP_PI_COMMAND ?? ''}\0${cwd}`
  let models = exactThinking.get(key)
  if (!models) {
    if (exactThinking.size >= MAX_CACHED_CATALOGS) exactThinking.delete(exactThinking.keys().next().value!)
    models = new Map<string, string[]>()
    exactThinking.set(key, models)
  }
  models.set(modelId, [...levels])
}
