import { createAgentMemoryProvider } from './provider-factory.mjs'
import { MemoryRuntime } from './runtime.mjs'

export function createAgentMemoryModule({ config, logger, conversationSync, classifyMemory }) {
  const agentMemory = new MemoryRuntime({
    provider: createAgentMemoryProvider(config, logger), logger, conversationSync,
    autoIngest: config.agentMemoryAutoIngest, classify: classifyMemory,
  })
  return { services: { agentMemory }, close: () => agentMemory.close() }
}

export { draftReply } from './confirmation.mjs'
