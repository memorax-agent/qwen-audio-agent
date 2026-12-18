/**
 * @typedef {{userId:string, sessionId:string, requestId:string, signal?:AbortSignal}} MemoryContext
 * @typedef {{content:string, source?:string, timestamp?:number, metadata?:object}} MemoryInput
 * @typedef {MemoryInput & {id:string}} Memory
 * @typedef {{ok:boolean, accepted?:boolean, taskId?:string, memoryIds?:string[], deletedCount?:number, error?:string}} MemoryResult
 * @typedef {{role:'user'|'assistant', content:string, timestamp?:number, metadata?:object}} Message
 * @typedef {object} MemoryProvider
 * @property {(ctx:MemoryContext) => Promise<Memory[]>} loadContext
 * @property {(ctx:MemoryContext, query:string, options?:{limit?:number}) => Promise<Memory[]>} search
 * @property {(ctx:MemoryContext, input:MemoryInput) => Promise<MemoryResult>} remember
 * @property {(ctx:MemoryContext, query:string) => Promise<MemoryResult>} forget
 * @property {(ctx:MemoryContext, messages:Message[]) => Promise<MemoryResult>} [ingest]
 */

export function assertMemoryProvider(provider, { autoIngest = false } = {}) {
  const methods = ['loadContext', 'search', 'remember', 'forget']
  if (autoIngest) methods.push('ingest')
  for (const name of methods) {
    if (typeof provider?.[name] !== 'function') throw new TypeError('Missing agent memory method: ' + name)
  }
  return provider
}
