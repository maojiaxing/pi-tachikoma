import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getPiAgentDir } from './paths.ts'
import { getPiCommand, resolveWindowsLauncher } from '../../pi-rpc/command.ts'
import { getPiChildEnv } from '../../pi-rpc/environment.ts'
import type { ConfigOption } from './events.ts'

const execFileAsync = promisify(execFile)
const catalogs = new Map<string, Promise<ConfigOption[]>>()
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

export async function getModelCatalog(cwd: string, modelId?: string): Promise<ConfigOption[]> {
  const key = `${getPiAgentDir()}\0${process.env.PI_ACP_PI_COMMAND ?? ''}\0${cwd}`
  let pending = catalogs.get(key)
  if (!pending) {
    pending = listModels(cwd).then(models => {
      const options: ConfigOption[] = []
      if (models.length) options.push({
        type: 'select', configId: 'model', category: 'model', name: 'Model',
        currentValue: `${models[0]!.provider}/${models[0]!.id}`,
        options: models.map(model => ({ value: `${model.provider}/${model.id}`, name: `${model.provider} ${model.id}` }))
      })
      options.push({
        type: 'select', configId: 'thought_level', category: 'thought_level', name: 'Thinking',
        currentValue: models[0]?.levels?.includes('medium') ? 'medium' : 'off',
        options: (models[0]?.levels ?? ['off']).map(value => ({ value, name: `Thinking: ${value}` }))
      })
      return options
    }).catch(error => { catalogs.delete(key); throw error })
    catalogs.set(key, pending)
  }
  const options = await pending
  const exact = modelId ? exactThinking.get(key)?.get(modelId) : undefined
  if (!exact) return options
  const thinking = options.find(option => option.configId === 'thought_level')
  if (!thinking) return options
  const selected = thinking.currentValue
  return options.map(option => option.configId !== 'thought_level' ? option : {
    ...option,
    currentValue: exact.includes(selected) ? selected : exact[0] ?? 'off',
    options: exact.map(value => ({ value, name: `Thinking: ${value}` }))
  })
}

export function recordExactThinking(cwd: string, modelId: string, levels: string[]): void {
  const key = `${getPiAgentDir()}\0${process.env.PI_ACP_PI_COMMAND ?? ''}\0${cwd}`
  const models = exactThinking.get(key) ?? new Map<string, string[]>()
  models.set(modelId, [...levels])
  exactThinking.set(key, models)
}
