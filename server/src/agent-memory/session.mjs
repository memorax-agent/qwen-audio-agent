import { randomUUID } from 'node:crypto'
import { draftReply } from './confirmation.mjs'
import { evidence, memoryContext } from './context.mjs'
import { memoryStatus } from './feedback.mjs'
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
  }

  context(signal) {
    return { userId: this.ownerId, sessionId: this.sessionId, requestId: randomUUID(), signal }
  }

  async initialize() {
    if (this.closed || this.snapshot) return
    this.loading?.abort()
    const controller = this.loading = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 1000)
    try {
      const items = await Promise.race([
        this.runtime.provider.loadContext(this.context(controller.signal)),
        new Promise(resolve => controller.signal.addEventListener('abort', () => resolve([]), { once: true })),
      ])
      if (!controller.signal.aborted) this.snapshot = items.slice(0, 5)
    } catch {
      if (!controller.signal.aborted) this.runtime.logger?.warn('agent_memory.open_unavailable')
    } finally {
      clearTimeout(timeout)
      if (this.loading === controller) this.loading = null
    }
  }

  interrupt() {
    this.epoch++
    this.query?.abort()
    this.query = null
  }

  invalidate() {
    this.interrupt()
    this.loading?.abort()
    this.snapshot = null
  }

  disconnect() {
    this.invalidate()
    this.pending = null
    this.live.beginTurn()
    this.live.prior = null
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.disconnect()
    this.runtime.sessions.delete(this)
    this.runtime.ingest?.flush(this)
  }

  beginTurn(turnId) {
    this.interrupt()
    this.live.beginTurn()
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
    if (this.pending && (turnId === this.pending.turnId ? revision : !reply)) this.pending = null
    if (this.pending?.action === 'forget' || /忘掉|忘记|删除.{0,20}记忆/u.test(transcript)) {
      this.runtime.ingest?.skip(this, turnId)
      return
    }

    const frontend = this.getFrontend()
    if (!frontend?.capabilities?.contextOnlyItems || frontend.capabilities.nativeDelegation
      || this.pending || !transcript) return
    const epoch = this.epoch
    const controller = this.query = new AbortController()
    const current = () => this.getFrontend() === frontend && frontend.ready && epoch === this.epoch
      && !this.turns.userSpeaking && turnGeneration === this.turns.turnGeneration
      && this.query === controller && !controller.signal.aborted
    this.runtime.search(this.context(controller.signal), transcript, 3)
      .then(items => {
        if (items.length && current()) return frontend.appendUserContext(memoryContext(items), { shouldInject: current })
      })
      .catch(() => {
        if (current()) this.runtime.logger?.warn('agent_memory.recall_unavailable')
      })
  }

  intercept(event, context, deliver) {
    return this.live.intercept(event, context, deliver)
  }

  async handleTool(op, { turnId, isCurrent = () => true }) {
    if (turnId && turnId !== this.turnId && op?.action !== 'search') return stale
    const operation = this.handleOperation(op, { turnId, isCurrent })
    const epoch = this.epoch
    const output = await operation
    if (!this.closed && epoch === this.epoch && isCurrent()) {
      const status = memoryStatus(output, turnId)
      if (status) this.onStatus(status)
    }
    return output
  }

  async handleOperation(op, { turnId, isCurrent = () => true }) {
    if (this.closed || !isCurrent()) return stale
    if (!validOperation(op)) return clarify
    this.interrupt()
    const epoch = this.epoch
    const current = () => epoch === this.epoch && !this.closed && isCurrent()
    const { action, query, content } = op
    try {
      if (action === 'search') {
        this.pending = null
        const controller = this.query = new AbortController()
        const items = await this.runtime.search(this.context(controller.signal), query)
        if (!current()) return stale
        return { status: items.length ? 'found' : 'not_found', items: evidence(items) }
      }
      // A delegation can arrive before ASR. Never borrow another turn's "yes".
      if (!turnId) return clarify
      if (['skip', 'forget'].includes(action) || this.pending?.action === 'forget') {
        this.runtime.ingest?.skip(this, turnId)
      }
      // Realtime drafts come from structured tools. Only approvals need final ASR.
      const approval = action === 'confirm'
      let text
      if (approval || this.getFrontend()?.capabilities?.nativeDelegation) {
        text = await this.transcripts.transcript(turnId, approval ? 5000 : 3000)
        if (!current()) return stale
        if (!text || turnId !== this.turns.committedTurnId || this.turns.userSpeaking) return clarify
      }
      if (action === 'skip' || action === 'cancel' || this.skippedTurnId === turnId) {
        this.pending = null
        this.runtime.ingest?.skip(this, turnId)
        return skipped
      }
      if (approval) {
        const draft = this.pending
        if (!draft || turnId === draft.turnId) return clarify
        const reply = draftReply(draft, text)
        if (reply?.action === 'clarify') {
          return { ...this.preview(), message: '仅听到附和，尚未执行。请用户明确确认。' }
        }
        if (reply?.action !== 'confirm') return this.preview()
        return this.#confirm(draft, turnId)
      }
      this.pending = { action, content, query, turnId, context: this.context() }
      return this.preview()
    } catch {
      return current() ? { status: 'unavailable', message: '记忆服务暂时无法确认结果。' } : stale
    }
  }

  async #confirm(draft, turnId) {
    // Coalesce duplicate calls. Only a new user turn may retry an uncertain receipt.
    if (!draft.attempt || (!draft.inFlight && draft.attemptTurn !== turnId)) {
      this.onStatus({ turnId, status: 'saving', action: draft.action })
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
    if (draft.action === 'forget' && result.error === 'not_found') {
      if (this.pending === draft) this.pending = null
      return { status: 'not_found', message: '没有找到与该范围匹配的记忆。' }
    }
    if (!this.closed && this.turnId === turnId) {
      this.onStatus({ turnId, status: result.ok === true ? 'completed' : 'unconfirmed',
        action: draft.action, ok: result.ok === true })
    }
    if (result.ok !== true) return { status: 'unconfirmed', message: '尚未确认完成，可重试原操作。' }
    if (this.pending === draft) this.pending = null
    return { status: 'completed', action: draft.action }
  }

  preview() {
    const { action, content, query } = this.pending
    return { status: 'confirm_required', action, content, query }
  }
}
