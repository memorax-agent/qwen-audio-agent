import { createMemoryModule } from '../memory/module.mjs'
import { createKnowledgeModule } from '../knowledge/module.mjs'
import { createAgentMemoryModule } from '../agent-memory/module.mjs'

// Explicit composition keeps optional features removable without teaching
// the Gateway how their stores, learners, providers or HTTP routes work.
const nativeMemory = [createMemoryModule]
const shared = [createKnowledgeModule]

export function optionalModuleFactories(config) {
  const mode = config.agentMemoryProvider || 'off'
  return [...(mode === 'off' ? nativeMemory : [createAgentMemoryModule]), ...shared]
}
