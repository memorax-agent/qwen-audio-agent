/**
 * @typedef {{userId:string, sessionId:string, requestId:string, signal?:AbortSignal}} MemoryContext
 * @typedef {{content:string, source?:string, timestamp?:number, metadata?:object}} MemoryInput
 * @typedef {MemoryInput & {id:string}} Memory
 * @typedef {{ok:boolean, memoryIds?:string[], error?:string}} MemoryResult
 * @typedef {{role:'user'|'assistant', content:string, timestamp?:number, metadata?:object}} Message
 * @typedef {object} MemoryProvider
 * @property {(ctx:MemoryContext) => Promise<Memory[]>} loadContext
 * @property {(ctx:MemoryContext, query:string, options?:{limit?:number}) => Promise<Memory[]>} search
 * @property {(ctx:MemoryContext, input:MemoryInput) => Promise<MemoryResult>} remember
 * @property {(ctx:MemoryContext, id:string, input:MemoryInput) => Promise<MemoryResult>} update
 * @property {(ctx:MemoryContext, id:string) => Promise<MemoryResult>} delete
 * @property {(ctx:MemoryContext, messages:Message[]) => Promise<MemoryResult>} [ingest]
 */

export function assertMemoryProvider(provider, { autoIngest = false } = {}) {
  const methods = ['loadContext', 'search', 'remember', 'update', 'delete']
  if (autoIngest) methods.push('ingest')
  for (const name of methods) {
    if (typeof provider?.[name] !== 'function') throw new TypeError('Missing agent memory method: ' + name)
  }
  return provider
}
