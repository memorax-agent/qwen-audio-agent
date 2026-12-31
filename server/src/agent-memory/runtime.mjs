import { randomUUID } from 'node:crypto'
import { assertMemoryProvider } from './provider.mjs'
import { MemoryIngest } from './ingest.mjs'
import { MemoryRouter } from './delegation.mjs'
import { ProactiveRecallController } from './proactive-recall.mjs'
import { MemorySession } from './session.mjs'
import { memoryContext } from './context.mjs'

const SEARCH_DEDUPE_SYSTEM = [
  '你是记忆检索去重判断器。给定「新检索query」和「尚未返回的在途检索列表」，判断新检索是否与列表中某条在途检索目的相同（查询同一对象、同一事件或同一事实，即使表述不同）。',
  '只输出单行结果，不要任何解释：',
  '- 若与第 k 条目的相同，只输出数字 k（如 1）；',
  '- 若与所有在途检索目的都不同，只输出 N。',
].join('\n')

function normalizeQuery(text) {
  return String(text || '').trim().toLowerCase().replace(/[\s，,。？！?!：:；;“”"'（）()]+/gu, '')
}

export class MemoryRuntime {
  constructor({ provider, autoIngest = false, dedupe = true, writeGuard = true, delegationIntercept = true, proactiveRecall = false, conversationSync, logger, classify, streamClassify = null, createFastAsr = null, recallLog }) {
    this.router = new MemoryRouter(classify, logger)
    this.provider = assertMemoryProvider(provider, { autoIngest })
    this.dedupe = Boolean(dedupe)
    this.writeGuard = Boolean(writeGuard)
    this.delegationIntercept = Boolean(delegationIntercept)
    this.proactiveRecall = Boolean(proactiveRecall)
    this.classify = typeof classify === 'function' ? classify : null
    this.streamClassify = streamClassify
    this.createFastAsr = typeof createFastAsr === 'function' ? createFastAsr : null
    this.logger = logger
    this.recallLog = recallLog
    this.ingest = autoIngest ? new MemoryIngest({ provider, conversationSync, logger }) : null
    this.sessions = new Set()
    this.writes = new Set()
    this.workQueries = new Map()
  }

  createProactiveRecall(options) {
    if (!this.proactiveRecall || !this.streamClassify) return null
    return new ProactiveRecallController({
      ...options,
      streamJudge: this.streamClassify,
      createFastAsr: options.createFastAsr ?? this.createFastAsr,
      logger: options.logger || this.logger,
    })
  }

  createSession(options) {
    const session = new MemorySession(this, options)
    this.sessions.add(session)
    return session
  }

  search(ctx, query, limit = 5) {
    return this.provider.search(ctx, query, { limit })
  }

  async matchInFlightSearch(query, activeSearches = []) {
    if (!Array.isArray(activeSearches) || activeSearches.length === 0) return null
    const normalized = normalizeQuery(query)
    if (normalized) {
      const exact = activeSearches.find(item => normalizeQuery(item?.query) === normalized)
      if (exact) {
        this.logger?.info('agent_memory.search_dedupe', {
          query,
          matchedQuery: exact.query,
          matchedSource: exact.source,
          method: 'exact',
          activeCount: activeSearches.length,
        })
        return exact
      }
    }
    if (!this.classify) return null
    const started = performance.now()
    const list = activeSearches
      .map((item, idx) => `${idx + 1}. [${item.source || 'search'}] ${item.query}`)
      .join('\n')
    try {
      const raw = await this.classify({
        system: SEARCH_DEDUPE_SYSTEM,
        user: `新检索query：${query}\n\n尚未返回的在途检索列表：\n${list}`,
      })
      const text = String(raw || '').trim()
      const numMatch = /^(\d+)/.exec(text)
      let matched = null
      if (numMatch) {
        const index = Number(numMatch[1]) - 1
        if (index >= 0 && index < activeSearches.length) matched = activeSearches[index]
      } else if (/^Y\b/iu.test(text) && activeSearches.length === 1) {
        matched = activeSearches[0]
      }
      this.logger?.info('agent_memory.search_dedupe', {
        query,
        matchedQuery: matched?.query || null,
        matchedSource: matched?.source || null,
        method: 'llm',
        activeCount: activeSearches.length,
        durationMs: Math.round(performance.now() - started),
      })
      return matched
    } catch (error) {
      this.logger?.warn('agent_memory.search_dedupe_failed', {
        query,
        error: error?.message || String(error),
      })
      return null
    }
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
