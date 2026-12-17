import { randomUUID } from 'node:crypto'
import { assertMemoryProvider } from './provider.mjs'
import { MemoryIngest } from './ingest.mjs'
import { MemoryRouter } from './delegation.mjs'
import { MemorySession } from './session.mjs'
import { memoryContext } from './context.mjs'

export class MemoryRuntime {
  constructor({ provider, autoIngest = false, conversationSync, logger, classify }) {
    this.router = new MemoryRouter(classify, logger)
    this.provider = assertMemoryProvider(provider, { autoIngest })
    this.logger = logger
    this.ingest = autoIngest ? new MemoryIngest({ provider, conversationSync, logger }) : null
    this.sessions = new Set()
    this.writes = new Set()
    this.workQueries = new Map()
  }

  createSession(options) {
    const session = new MemorySession(this, options)
    this.sessions.add(session)
    return session
  }

  search(ctx, query, limit = 5) {
    return this.provider.search(ctx, query, { limit })
  }

  async locate(ctx, query) {
    const matches = await this.search(ctx, query)
    return [...new Map(matches.map(m => [m.id, m])).values()]
  }

  // Committed writes outlive playback and transport cancellation.
  commit(ctx, { action, input, id }) {
    const write = async () => {
      const result = action === 'remember' ? await this.provider.remember(ctx, input)
        : action === 'update' ? await this.provider.update(ctx, id, input)
          : await this.provider.delete(ctx, id)
      if (result.ok === true && action !== 'remember') {
        for (const [controller, ownerId] of this.workQueries) {
          if (ownerId === ctx.userId) controller.abort()
        }
        for (const session of this.sessions) {
          if (session.ownerId === ctx.userId) session.invalidate(id)
        }
      }
      return result
    }
    const pending = write().finally(() => this.writes.delete(pending))
    this.writes.add(pending)
    return pending
  }

  async prepareWorkContext({ objective }, { ownerId, sessionId, signal }) {
    const controller = new AbortController()
    this.workQueries.set(controller, ownerId)
    const ctx = { userId: ownerId, sessionId, requestId: randomUUID(),
      signal: AbortSignal.any([signal, controller.signal, AbortSignal.timeout(1200)].filter(Boolean)) }
    try {
      const matches = await this.search(ctx, objective, 3)
      ctx.signal.throwIfAborted()
      return memoryContext(matches)
    } catch {
      signal?.throwIfAborted()
      if (!controller.signal.aborted) this.logger?.warn('agent_memory.task_recall_unavailable')
      return ''
    } finally {
      this.workQueries.delete(controller)
    }
  }

  async close() {
    for (const controller of this.workQueries.keys()) controller.abort()
    for (const session of this.sessions) session.close()
    await Promise.allSettled([...this.writes, ...(this.ingest?.active || [])])
    await this.provider.close?.()
  }
}
