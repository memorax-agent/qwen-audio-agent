import { randomUUID } from 'node:crypto'
import { draftReply } from './confirmation.mjs'
import { candidateGuidance, evidence, memoryContext } from './context.mjs'
import { memoryStatus, operationParams, receipt } from './feedback.mjs'
import { LiveMemory } from './live.mjs'
import { memoryToolSource, validOperation } from './tools.mjs'

const clarify = { status: 'clarify', message: '请重新说明要操作的记忆和内容。' }
const stale = { status: 'cancelled' }
const skipped = { status: 'skipped', message: '本次不保存。' }
const skip = /别记|不要记|别保存|不要保存|不留存|do not (?:save|remember)/iu

export class MemorySession {
  constructor(runtime, { ownerId, sessionId, turns, transcripts, getFrontend, onStatus = () => {} }) {
    this.onStatus = onStatus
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

  input({ turnId, turnGeneration, transcript, revision }) {
    if (this.closed || turnGeneration !== this.turns.turnGeneration) return
    if (revision || this.turnId !== turnId) this.beginTurn(turnId)
    const reply = draftReply(this.pending, transcript)
    if (this.getFrontend()?.capabilities?.nativeDelegation) {
      this.live.input({ turnId, turnGeneration, transcript }, reply)
    }
    if (skip.test(transcript)) {
      this.skippedTurnId = turnId
      if (this.pending?.turnId === turnId) {
        this.interrupt()
        this.onStatus(memoryStatus(skipped, turnId))
      }
      this.pending = null
      this.runtime.ingest?.skip(this, turnId)
      return
    }
    const writeGuard = this.runtime.writeGuard !== false
    if (writeGuard && this.pending && (turnId === this.pending.turnId ? revision : !reply)) this.pending = null
    if (this.pending?.action === 'forget' || /忘掉|忘记|删除.{0,20}记忆/u.test(transcript)) {
      this.runtime.ingest?.skip(this, turnId)
    }
  }

  intercept(event, context, deliver) {
    return this.live.intercept(event, context, deliver)
  }

  async handleTool(op, { turnId, isCurrent = () => true, callId, observeOutput }) {
    if (turnId && turnId !== this.turnId && op?.action !== 'search') return stale
    const started = performance.now()
    const pendingBefore = this.pending
    const operation = this.handleOperation(op, { turnId, isCurrent, callId, observeOutput })
    const epoch = this.epoch
    const output = await operation
    if (!this.closed && epoch === this.epoch && isCurrent()) {
      const status = memoryStatus(output, turnId, {
        id: callId,
        action: op?.action,
        params: operationParams(op) || operationParams(pendingBefore),
        durationMs: Math.round(performance.now() - started),
      })
      if (status) this.onStatus(status)
    }
    return output
  }

  async searchDelegation(query, { turnId, callId, observeOutput } = {}) {
    if (this.closed) return { output: stale, alive: () => false }
    const searchEpoch = this.searchEpoch
    const alive = () => !this.closed && this.searchEpoch === searchEpoch
    if (!validOperation({ action: 'search', query })) return { output: clarify, alive }
    const controller = new AbortController()
    this.delegatedQueries.add(controller)
    const ctx = this.context(controller.signal)
    const finish = this.runtime.recallLog?.start(ctx, 'search', { query, turnId, callId })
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
    finish?.(output.status, items, output, observeOutput)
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
      const controller = this.query = new AbortController()
      this.queries.add(controller)
      const ctx = this.context(controller.signal)
      const finish = this.runtime.recallLog?.start(ctx, 'search', { query, turnId, callId })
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
      finish?.(output.status, items, output, observeOutput)
      return output
    }
    try {
      const writeGuard = this.runtime.writeGuard !== false
      const effectiveTurnId = turnId || (!writeGuard ? (callId || 'live') : '')
      // A delegation can arrive before ASR. Never borrow another turn's "yes".
      if (!effectiveTurnId) return clarify
      if (['skip', 'forget'].includes(action) || this.pending?.action === 'forget') {
        this.runtime.ingest?.skip(this, effectiveTurnId)
      }
      // Realtime drafts come from structured tools. Only approvals need final ASR.
      const approval = action === 'confirm'
      let text
      if (writeGuard && (approval || this.getFrontend()?.capabilities?.nativeDelegation)) {
        text = await this.transcripts.transcript(effectiveTurnId, approval ? 5000 : 3000)
        if (!current()) return stale
        if (!text || (!continuous && (effectiveTurnId !== this.turns.committedTurnId || this.turns.userSpeaking))) return clarify
      }
      if (action === 'skip' || action === 'cancel' || this.skippedTurnId === effectiveTurnId) {
        this.pending = null
        this.runtime.ingest?.skip(this, effectiveTurnId)
        return skipped
      }
      if (approval) {
        const draft = this.pending
        if (!draft) {
          return {
            status: 'clarify',
            reason: 'missing_draft',
            message: '当前没有有效待确认草稿，请根据最近对话重新调用 remember 创建最新草稿，复述后再请用户确认。',
          }
        }
        if (effectiveTurnId === draft.turnId) return clarify
        if (writeGuard) {
          const reply = draftReply(draft, text)
          if (reply?.action === 'clarify') {
            return { ...this.preview(), message: '仅听到附和，尚未执行。请用户明确确认。' }
          }
          if (reply?.action !== 'confirm') return this.preview()
        }
        return this.#confirm(draft, effectiveTurnId, { callId, isCurrent })
      }
      this.pending = { action, content, query, turnId: effectiveTurnId, context: this.context() }
      return this.preview()
    } catch {
      return current() ? { status: 'unavailable', message: '记忆服务暂时无法确认结果。' } : stale
    }
  }

  async #confirm(draft, turnId, { callId, isCurrent = () => false } = {}) {
    const params = operationParams(draft)
    const id = callId || undefined
    const started = performance.now()
    // Coalesce duplicate calls. Only a new user turn may retry an uncertain receipt.
    if (!draft.attempt || (!draft.inFlight && draft.attemptTurn !== turnId)) {
      this.onStatus({
        ...(id ? { id } : {}),
        turnId,
        status: 'saving',
        action: draft.action,
        ...(params ? { params } : {}),
      })
      draft.inFlight = true
      draft.timestamp ??= Date.now()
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
    if (!this.closed && (this.turnId === turnId || (this.isContinuousDuplex() && isCurrent()))) {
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
