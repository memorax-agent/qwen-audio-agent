import { randomUUID } from 'node:crypto'
import { assertMemoryProvider } from './provider.mjs'
import { MemoryIngest } from './ingest.mjs'
import { MemoryRouter } from './delegation.mjs'
import { MemorySession } from './session.mjs'
import { memoryContext } from './context.mjs'

export class MemoryRuntime {
  constructor({ provider, autoIngest = false, dedupe = true, writeGuard = true, conversationSync, logger, classify, recallLog }) {
    this.router = new MemoryRouter(classify, logger)
    this.provider = assertMemoryProvider(provider, { autoIngest })
    this.dedupe = Boolean(dedupe)
    this.writeGuard = Boolean(writeGuard)
    this.logger = logger
    this.recallLog = recallLog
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

  // Committed writes outlive playback and transport cancellation.
  commit(ctx, { action, input, query }) {
    const write = async () => {
      const result = action === 'forget'
        ? await this.provider.forget(ctx, query)
        : await this.provider.remember(ctx, input)
      if (action === 'forget' && result.ok === true && result.deletedCount === 0) {
        return { ok: false, deletedCount: 0, error: 'not_found' }
      }
      if (result.ok === true) {
        for (const [controller, ownerId] of this.workQueries) {
          if (ownerId === ctx.userId) controller.abort()
        }
        for (const session of this.sessions) {
          if (session.ownerId === ctx.userId) session.invalidate()
        }
      }
      return result
    }
    const pending = write().finally(() => this.writes.delete(pending))
    this.writes.add(pending)
    return pending
  }

  async prepareWorkContext({ objective }, { ownerId, sessionId, turnId, signal }) {
    const controller = new AbortController()
    this.workQueries.set(controller, ownerId)
    const ctx = { userId: ownerId, sessionId, requestId: randomUUID(),
      signal: AbortSignal.any([signal, controller.signal, AbortSignal.timeout(1200)].filter(Boolean)) }
    const finish = this.recallLog?.start(ctx, 'work', { query: objective, turnId })
    try {
      const matches = await this.search(ctx, objective, 3)
      ctx.signal.throwIfAborted()
      const content = memoryContext(matches)
      finish?.('ok', matches, content)
      return content
    } catch {
      finish?.(ctx.signal.aborted ? 'cancelled' : 'unavailable', null, null)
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
    await this.recallLog?.close()
  }
}
