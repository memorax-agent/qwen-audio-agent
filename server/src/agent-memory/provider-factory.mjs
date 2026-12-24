import { MockMemoryProvider } from './providers/mock/provider.mjs'
import { MemoraxProvider } from './providers/memorax/provider.mjs'

export function createAgentMemoryProvider(config, logger) {
  switch (config.agentMemoryProvider) {
    case 'mock': return new MockMemoryProvider({ delayMs: config.agentMemoryMockDelayMs })
    case 'memorax': return new MemoraxProvider({
      baseUrl: config.memoraxBaseUrl, apiKey: config.memoraxApiKey, logger,
      tlsServername: config.memoraxTlsServername, namespace: config.memoraxNamespace,
      apiMode: config.memoraxApiMode, platform: config.memoraxPlatform,
    })
    default: throw new Error('AGENT_MEMORY_PROVIDER must be off, mock or memorax')
  }
}
