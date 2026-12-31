import { randomUUID } from 'node:crypto'
import { candidateGuidance, evidence, memoryContext } from './context.mjs'
import { memoryStatus, operationParams, receipt } from './feedback.mjs'
import { LiveMemory } from './live.mjs'
import { memoryToolSource, validOperation } from './tools.mjs'

const clarify = { status: 'clarify', message: '请重新说明要操作的记忆和内容。' }
const stale = { status: 'cancelled' }
const skipped = { status: 'skipped', message: '本次不保存。' }

export class MemorySession {
  constructor(runtime, { ownerId, sessionId, turns, transcripts, getFrontend, onStatus = () => {}, onSettled = () => {} }) {
    this.onStatus = onStatus
    this.onSettled = onSettled
    this.live = new LiveMemory(this)
    Object.assign(this, { runtime, ownerId, sessionId, turns, transcripts, getFrontend })
    this.toolSource = memoryToolSource(this)
    this.snapshot = null
    this.pending = null
    this.closed = false
    this.epoch = 0
    this.queries = new Set()
    this.searchEpoch = 0
    this.delegatedQueries = new Set()
    this.inFlightSearches = new Map()
    this.recentCompletedSearches = []
    this.searchHistory = []
  }

  isContinuousDuplex() {
    const capabilities = this.getFrontend?.()?.capabilities
    return Boolean(capabilities?.concurrentVoicePlayback && capabilities?.nativeDelegation)
  }

  context(signal) {
    return { userId: this.ownerId, sessionId: this.sessionId, requestId: randomUUID(), signal }
  }

  async initialize() {
    if (this.closed || this.snapshot) return
    this.loading?.abort()
    const controller = this.loading = new AbortController()
    let abortStatus = 'cancelled'
    const timeout = setTimeout(() => {
      abortStatus = 'timeout'
      controller.abort()
    }, 1500)
    const ctx = this.context(controller.signal)
    const finish = this.runtime.recallLog?.start(ctx, 'opening')
    try {
      const items = await Promise.race([
        this.runtime.provider.loadContext(ctx),
        new Promise(resolve => controller.signal.addEventListener('abort', () => resolve([]), { once: true })),
      ])
      if (!controller.signal.aborted) {
        this.snapshot = items.slice(0, 5)
        finish?.('ok', items, memoryContext(this.snapshot))
      }
    } catch {
      if (!controller.signal.aborted) {
        finish?.('unavailable', null, null)
        this.runtime.logger?.warn('agent_memory.open_unavailable')
      }
    } finally {
      if (controller.signal.aborted) finish?.(abortStatus, null, null)
      clearTimeout(timeout)
      if (this.loading === controller) this.loading = null
    }
  }

  interrupt() {
    this.epoch++
    for (const controller of this.queries) controller.abort()
    this.queries.clear()
    this.query = null
  }

  invalidate() {
    this.searchEpoch++
    this.interrupt()
    this.loading?.abort()
    for (const controller of this.delegatedQueries) controller.abort()
    this.delegatedQueries.clear()
    this.inFlightSearches.clear()
    this.recentCompletedSearches = []
    this.snapshot = null
  }

  disconnect() {
    this.invalidate()
    this.pending = null
    this.live.reset()
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.disconnect()
    this.runtime.sessions.delete(this)
    this.runtime.ingest?.flush(this)
  }

  beginTurn(turnId) {
    const continuous = this.isContinuousDuplex()
    if (!continuous) this.interrupt()
    this.live.beginTurn({ continuous })
    this.turnId = turnId
    this.skippedTurnId = null
  }

  input({ turnId, turnGeneration, revision }) {
    if (this.closed || turnGeneration !== this.turns.turnGeneration) return
    if (revision || this.turnId !== turnId) this.beginTurn(turnId)
    if (this.pending?.action === 'forget') {
      this.runtime.ingest?.skip(this, turnId)
    }
  }

  intercept(event, context, deliver) {
    return this.live.intercept(event, context, deliver)
  }

  statusId(callId) {
    if (!callId) return undefined
    const connectionId = String(this.getFrontend?.()?.connectionId || '').trim()
    return connectionId ? `${connectionId}:${callId}` : callId
  }

  recordSearch({ query, source = 'search', turnId = '', now = Date.now(), windowMs = 120_000 }) {
    const clean = String(query || '').trim()
    if (!clean) return null
    const cutoff = now - windowMs
    while (this.searchHistory.length && this.searchHistory[0].at < cutoff) {
      this.searchHistory.shift()
    }
    const entry = { query: clean, source, turnId, at: now, status: 'searching' }
    this.searchHistory.push(entry)
    if (this.searchHistory.length > 12) {
      this.searchHistory.splice(0, this.searchHistory.length - 12)
    }
    return entry
  }

  recentSearches({ now = Date.now(), windowMs = 120_000 } = {}) {
    const cutoff = now - windowMs
    return this.searchHistory.filter(item => item.at >= cutoff)
  }

  #matchRecentExact(query, now = Date.now(), graceMs = 3000) {
    const cutoff = now - graceMs
    while (this.recentCompletedSearches.length && this.recentCompletedSearches[0].completedAt < cutoff) {
      this.recentCompletedSearches.shift()
    }
    const clean = String(query || '').trim().toLowerCase().replace(/[\s，,。？！?!：:；;“”"'（）()]+/gu, '')
    if (!clean) return null
    return this.recentCompletedSearches.find(item => (
      String(item.query || '').trim().toLowerCase().replace(/[\s，,。？！?!：:；;“”"'（）()]+/gu, '') === clean
    )) || null
  }

  async #matchInFlight(query) {
    if (!this.inFlightSearches.size) return null
    const active = [...this.inFlightSearches.values()]
    return this.runtime.matchInFlightSearch?.(query, active) || null
  }

  #trackInFlight(query, source, promise) {
    const id = randomUUID()
    const entry = { id, query, source, promise, startedAt: Date.now() }
    this.inFlightSearches.set(id, entry)
    promise.then(output => {
      if (output && output.status !== 'cancelled' && output.status !== 'unavailable') {
        this.recentCompletedSearches.push({
          ...entry,
          completedAt: Date.now(),
        })
        if (this.recentCompletedSearches.length > 6) {
          this.recentCompletedSearches.splice(0, this.recentCompletedSearches.length - 6)
        }
      }
    }).catch(() => {}).finally(() => {
      if (this.inFlightSearches.get(id) === entry) this.inFlightSearches.delete(id)
    })
    return entry
  }

  async handleTool(op, { turnId, isCurrent = () => true, callId, observeOutput }) {
    const effectiveTurnId = turnId || callId || 'live'
    const started = performance.now()
    const pendingBefore = this.pending
    const operation = this.handleOperation(op, { turnId: effectiveTurnId, isCurrent, callId, observeOutput })
    const epoch = this.epoch
    const output = await operation
    if (output?.deduped) {
      const { deduped: _deduped, reusedQuery: _reusedQuery, ...cleanOutput } = output
      return cleanOutput
    }
    if (!this.closed && epoch === this.epoch && isCurrent()) {
      const status = memoryStatus(output, effectiveTurnId, {
        id: this.statusId(callId),
        action: op?.action,
        params: operationParams(op) || operationParams(pendingBefore),
        durationMs: Math.round(performance.now() - started),
      })
      if (status) this.onStatus(status)
    }
    return output
  }

  async searchDelegation(query, { turnId, callId, observeOutput, source = 'proactive' } = {}) {
    if (this.closed) return { output: stale, alive: () => false }
    const searchEpoch = this.searchEpoch
    const alive = () => !this.closed && this.searchEpoch === searchEpoch
    if (!validOperation({ action: 'search', query })) return { output: clarify, alive }
    const recentExact = this.#matchRecentExact(query)
    if (recentExact) {
      return {
        output: { status: 'deduped', reusedQuery: recentExact.query },
        alive,
        deduped: true,
        reusedQuery: recentExact.query,
      }
    }
    if (this.inFlightSearches.size > 0) {
      const matched = await this.#matchInFlight(query)
      if (!alive()) return { output: stale, alive }
      if (matched) {
        return {
          output: { status: 'deduped', reusedQuery: matched.query },
          alive,
          deduped: true,
          reusedQuery: matched.query,
        }
      }
    }
    const controller = new AbortController()
    this.delegatedQueries.add(controller)
    const ctx = this.context(controller.signal)
    const finish = this.runtime.recallLog?.start(ctx, 'search', { query, turnId, callId })
    const historyRecord = this.recordSearch({ query, source, turnId })
    const statusId = this.statusId(callId)
    this.onStatus({
      ...(statusId ? { id: statusId } : {}),
      turnId: turnId || callId || 'live',
      action: 'search',
      status: 'searching',
      params: { query },
    })
    const run = (async () => {
      let items, output
      try {
        items = await this.runtime.search(ctx, query)
        if (!alive()) output = stale
        else if (items.some(item => item.metadata?.candidate)) {
          output = { status: 'candidates', message: candidateGuidance, items: evidence(items) }
        } else output = { status: items.length ? 'found' : 'not_found', items: evidence(items) }
      } catch {
        output = alive() ? { status: 'unavailable', message: '记忆服务暂时无法确认结果。' } : stale
      } finally {
        this.delegatedQueries.delete(controller)
      }
      if (output.status === 'cancelled' && !this.closed) {
        this.onStatus({
          ...(statusId ? { id: statusId } : {}),
          turnId: turnId || callId || 'live',
          action: 'search',
          status: 'skipped',
          detail: '检索已取消',
          params: { query },
        })
      }
      if (historyRecord) historyRecord.status = output.status
      finish?.(output.status, items, output, observeOutput)
      return output
    })()
    this.#trackInFlight(query, source, run)
    const output = await run
    return { output, alive }
  }

  async handleOperation(op, { turnId, isCurrent = () => true, callId, observeOutput }) {
    if (this.closed || !isCurrent()) return stale
    if (!validOperation(op)) return clarify
    const continuous = this.isContinuousDuplex()
    if (!continuous || op.action !== 'search') this.interrupt()
    const epoch = this.epoch
    const current = () => epoch === this.epoch && !this.closed && isCurrent()
    const { action, query, content } = op
    if (action === 'search') {
      if (!continuous) this.pending = null
      const recentExact = this.#matchRecentExact(query)
      if (recentExact) {
        const reused = await recentExact.promise
        if (!current()) return stale
        return { ...reused, deduped: true, reusedQuery: recentExact.query }
      }
      if (this.inFlightSearches.size > 0) {
        const matched = await this.#matchInFlight(query)
        if (!current()) return stale
        if (matched) {
          const reused = await matched.promise
          if (!current()) return stale
          return { ...reused, deduped: true, reusedQuery: matched.query }
        }
      }
      const controller = this.query = new AbortController()
      this.queries.add(controller)
      const ctx = this.context(controller.signal)
      const finish = this.runtime.recallLog?.start(ctx, 'search', { query, turnId, callId })
      const historyRecord = this.recordSearch({ query, source: 'tool', turnId })
      const statusId = this.statusId(callId)
      this.onStatus({
        ...(statusId ? { id: statusId } : {}),
        turnId: turnId || callId || 'live',
        action: 'search',
        status: 'searching',
        params: { query },
      })
      const run = (async () => {
        let items, output
        try {
          items = await this.runtime.search(ctx, query)
          if (!current()) output = stale
          else if (items.some(item => item.metadata?.candidate)) {
            output = { status: 'candidates', message: candidateGuidance, items: evidence(items) }
          } else output = { status: items.length ? 'found' : 'not_found', items: evidence(items) }
        } catch {
          output = current() ? { status: 'unavailable', message: '记忆服务暂时无法确认结果。' } : stale
        } finally {
          this.queries.delete(controller)
          if (this.query === controller) this.query = null
        }
        if (output.status === 'cancelled' && !this.closed) {
          this.onStatus({
            ...(statusId ? { id: statusId } : {}),
            turnId: turnId || callId || 'live',
            action: 'search',
            status: 'skipped',
            detail: '检索已取消',
            params: { query },
          })
        }
        if (historyRecord) historyRecord.status = output.status
        finish?.(output.status, items, output, observeOutput)
        return output
      })()
      this.#trackInFlight(query, 'tool', run)
      return run
    }
    try {
      const effectiveTurnId = turnId || callId || 'live'
      if (['skip', 'forget'].includes(action) || this.pending?.action === 'forget') {
        this.runtime.ingest?.skip(this, effectiveTurnId)
      }
      if (action === 'skip' || action === 'cancel') {
        this.pending = null
        this.runtime.ingest?.skip(this, effectiveTurnId)
        return skipped
      }
      if (action === 'confirm') {
        const draft = this.pending
        if (!draft) {
          return {
            status: 'clarify',
            reason: 'missing_draft',
            message: '当前没有有效待确认草稿，请根据最近对话重新调用 remember 或 forget 创建最新草稿，复述后再请用户确认。',
          }
        }
        return this.#confirm(draft, effectiveTurnId, { callId })
      }
      this.pending = {
        action,
        content: typeof content === 'string' ? content.trim() : undefined,
        query: typeof query === 'string' ? query.trim() : undefined,
        turnId: effectiveTurnId,
        context: this.context(),
      }
      return this.preview()
    } catch {
      return current() ? { status: 'unavailable', message: '记忆服务暂时无法确认结果。' } : stale
    }
  }

  async #confirm(draft, turnId, { callId } = {}) {
    const params = operationParams(draft)
    const id = this.statusId(callId)
    const started = performance.now()
    // Coalesce concurrent calls while in flight; retries are unrestricted.
    if (!draft.attempt || !draft.inFlight) {
      this.onStatus({
        ...(id ? { id } : {}),
        turnId,
        status: 'saving',
        action: draft.action,
        ...(params ? { params } : {}),
      })
      draft.inFlight = true
      draft.timestamp ??= Date.now()
      draft.context.onSettled = outcome => {
        if (this.closed) return
        const ok = outcome?.ok === true
        const finalStatus = ok ? 'completed' : 'unconfirmed'
        const finalOutput = ok
          ? { status: 'completed', action: draft.action }
          : { status: 'unconfirmed', action: draft.action, message: '后台保存未能确认完成，请稍后重试。' }
        const finalResult = receipt(finalOutput)
        this.onStatus({
          ...(id ? { id } : {}),
          turnId,
          status: finalStatus,
          action: draft.action,
          ok,
          ...(params ? { params } : {}),
          result: finalResult,
          durationMs: Math.round(performance.now() - started),
        })
        this.onSettled({
          id,
          turnId,
          action: draft.action,
          ok,
          status: finalStatus,
          params,
          result: finalResult,
          ...(outcome?.error ? { error: outcome.error } : {}),
        })
      }
      const operation = draft.action === 'forget'
        ? { action: 'forget', query: draft.query }
        : { action: 'remember', input: { content: draft.content, timestamp: draft.timestamp, source: 'user-confirmed' } }
      draft.attempt = this.runtime.commit(draft.context, operation)
        .catch(() => ({ ok: false })).finally(() => { draft.inFlight = false })
    }
    draft.attemptTurn = turnId
    const result = await draft.attempt
    const durationMs = Math.round(performance.now() - started)
    if (draft.action === 'forget' && result.error === 'unsupported') {
      if (this.pending === draft) this.pending = null
      return { status: 'unsupported', action: draft.action, message: '当前记忆环境暂不支持删除记忆。' }
    }
    if (draft.action === 'forget' && result.error === 'not_found') {
      if (this.pending === draft) this.pending = null
      return { status: 'not_found', action: draft.action, message: '没有找到与该范围匹配的记忆。' }
    }
    const accepted = result.ok === true && result.accepted === true
    const status = accepted ? 'accepted' : result.ok === true ? 'completed' : 'unconfirmed'
    const output = result.ok !== true
      ? { status: 'unconfirmed', action: draft.action, message: '尚未确认完成，可重试原操作。' }
      : accepted
        ? { status, action: draft.action, message: '保存请求已受理，正在处理，尚未确认保存完成。' }
        : { status, action: draft.action }
    if (!this.closed) {
      this.onStatus({
        ...(id ? { id } : {}),
        turnId,
        status,
        action: draft.action,
        ok: status === 'completed',
        ...(params ? { params } : {}),
        result: receipt(output),
        durationMs,
      })
    }
    if (result.ok !== true) return output
    if (this.pending === draft) this.pending = null
    return output
  }

  preview() {
    const { action, content, query } = this.pending
    return { status: 'confirm_required', action, content, query }
  }
}
