import { createAgentMemoryProvider } from './provider-factory.mjs'
import { DashScopeStreamingAsr } from './dashscope-asr.mjs'
import { MemoryRuntime } from './runtime.mjs'
import { RecallLog } from './recall-log.mjs'

export function createAgentMemoryModule({ config, logger, conversationSync, classifyMemory, streamClassifyMemory }) {
  const asrModel = String(config.agentMemoryAsrModel || '').trim()
  const asrEnabled = Boolean(asrModel && !/^(false|0|off|none)$/i.test(asrModel) && config.agentMemoryAsrApiKey)
  const createFastAsr = asrEnabled
    ? ({ onTranscript, logger: asrLogger }) => new DashScopeStreamingAsr({
        apiKey: config.agentMemoryAsrApiKey,
        url: config.agentMemoryAsrUrl,
        model: asrModel,
        onTranscript,
        logger: asrLogger || logger,
      })
    : null
  const agentMemory = new MemoryRuntime({
    provider: createAgentMemoryProvider(config, logger), logger, conversationSync,
    autoIngest: config.agentMemoryAutoIngest, dedupe: config.agentMemoryDedupe ?? false,
    writeGuard: config.agentMemoryWriteGuard ?? true,
    delegationIntercept: config.agentMemoryDelegationIntercept ?? true,
    proactiveRecall: config.agentMemoryProactiveRecall ?? false,
    classify: classifyMemory,
    streamClassify: streamClassifyMemory,
    createFastAsr,
    recallLog: config.agentMemoryDebugRecall ? new RecallLog(config.stateDirectory, logger) : null,
  })
  return { services: { agentMemory }, close: () => agentMemory.close() }
}

export { draftReply } from './confirmation.mjs'
