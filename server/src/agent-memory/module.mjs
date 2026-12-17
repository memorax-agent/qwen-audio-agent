import { createAgentMemoryProvider } from './provider-factory.mjs'
import { MemoryRuntime } from './runtime.mjs'

export function createAgentMemoryModule({ config, logger, conversationSync }) {
  const agentMemory = new MemoryRuntime({
    provider: createAgentMemoryProvider(config, logger), logger, conversationSync,
    autoIngest: config.agentMemoryAutoIngest,
  })
  return { services: { agentMemory }, close: () => agentMemory.close() }
}
