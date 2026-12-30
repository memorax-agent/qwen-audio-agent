import { createAgentMemoryProvider } from './provider-factory.mjs'
import { MemoryRuntime } from './runtime.mjs'
import { RecallLog } from './recall-log.mjs'

export function createAgentMemoryModule({ config, logger, conversationSync, classifyMemory }) {
  const agentMemory = new MemoryRuntime({
    provider: createAgentMemoryProvider(config, logger), logger, conversationSync,
    autoIngest: config.agentMemoryAutoIngest, dedupe: config.agentMemoryDedupe ?? false,
    writeGuard: config.agentMemoryWriteGuard ?? true,
    classify: classifyMemory,
    recallLog: config.agentMemoryDebugRecall ? new RecallLog(config.stateDirectory, logger) : null,
  })
  return { services: { agentMemory }, close: () => agentMemory.close() }
}

export { draftReply } from './confirmation.mjs'
