import type { AcpClient } from '../../../src/acp/core/contracts.ts'
import type { PiPromptDisposition, PiRpc, PiRpcEvent, PiSessionStats } from '../../../src/pi-rpc/process.ts'

type SessionUpdate = Parameters<AcpClient['sessionUpdate']>[0]

export class FakeAcpClient implements AcpClient {
  readonly updates: SessionUpdate[] = []
  readonly signal = new AbortController().signal

  async sessionUpdate(msg: SessionUpdate): Promise<void> {
    this.updates.push(msg)
  }

  async requestPermission() {
    return { outcome: { outcome: 'cancelled' as const } }
  }

  async createElicitation() {
    return { action: 'cancel' as const }
  }
}

export class FakePiRpcProcess implements PiRpc {
  private handlers: Array<(ev: PiRpcEvent) => void> = []

  // spies
  readonly prompts: Array<{ message: string; attachments: unknown[] }> = []
  readonly extensionUiResponses: unknown[] = []
  abortCount = 0
  disposeCount = 0
  getSessionStatsCount = 0

  sessionStats: PiSessionStats = {}
  /** When set, `getSessionStats()` rejects with this error. */
  sessionStatsError: unknown = null

  dispose(): void {
    this.disposeCount++
  }

  onEvent(handler: (ev: PiRpcEvent) => void): () => void {
    this.handlers.push(handler)
    return () => {
      this.handlers = this.handlers.filter(h => h !== handler)
    }
  }

  emit(ev: PiRpcEvent) {
    for (const h of this.handlers) h(ev)
  }

  promptDisposition: PiPromptDisposition | undefined

  async prompt(
    message: string,
    attachments: unknown[] = [],
    _timeoutMs?: number,
    onDisposition?: (disposition: PiPromptDisposition | undefined) => void
  ): Promise<PiPromptDisposition | undefined> {
    this.prompts.push({ message, attachments })
    onDisposition?.(this.promptDisposition)
    return this.promptDisposition
  }

  async abort(): Promise<void> {
    this.abortCount += 1
  }

  async sendExtensionUiResponse(response: unknown): Promise<void> {
    this.extensionUiResponses.push(response)
  }

  async getState(): Promise<any> {
    return { thinkingLevel: 'medium' }
  }

  async getAvailableModels(): Promise<any> {
    return { models: [{ provider: 'test', id: 'model', name: 'model' }] }
  }

  async getAvailableThinkingLevels(): Promise<string[]> {
    return ['medium', 'high']
  }

  async getMessages(): Promise<any> {
    return { messages: [] }
  }

  async getSessionStats(): Promise<PiSessionStats> {
    this.getSessionStatsCount += 1
    if (this.sessionStatsError) throw this.sessionStatsError
    return this.sessionStats
  }

  // Remainder of the PiRpc surface: tests override these per-case, so the defaults are inert.
  consumePreludeLines(): string[] {
    return []
  }

  async setModel(_provider: string, _modelId: string): Promise<void> {}

  async compact(_customInstructions?: string): Promise<unknown> {
    return {}
  }

  async setThinkingLevel(_level: string): Promise<void> {}

  async setFollowUpMode(_mode: 'all' | 'one-at-a-time'): Promise<void> {}

  async setSteeringMode(_mode: 'all' | 'one-at-a-time'): Promise<void> {}

  async setAutoCompaction(_enabled: boolean): Promise<void> {}

  async setSessionName(_name: string): Promise<void> {}

  async exportHtml(outputPath?: string): Promise<{ path: string }> {
    return { path: outputPath ?? '' }
  }

  async switchSession(_sessionPath: string): Promise<void> {}

  async getCommands(): Promise<unknown> {
    return { commands: [] }
  }
}
