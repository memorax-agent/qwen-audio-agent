import { randomUUID } from 'node:crypto'
import { draftReply } from './confirmation.mjs'
import { evidence, memoryContext } from './context.mjs'
import { realtimeInput, realtimeOperation, needsConfirmation } from './realtime.mjs'
import { memoryStatus } from './feedback.mjs'
import { LiveMemory } from './live.mjs'
import { memoryToolSource, validOperation } from './tools.mjs'

const clarify = { status: 'clarify', message: '请重新说明要操作的记忆和内容。' }
const stale = { status: 'cancelled' }
const skip = /别记|不要记|别保存|不要保存|不留存|do not (?:save|remember)/iu

export class MemorySession {
  constructor(runtime, { ownerId, sessionId, turns, transcripts, getFrontend, onStatus = () => {} }) {
    this.realtime = {}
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

  invalidate(id) {
    this.interrupt()
    this.loading?.abort()
    this.snapshot = null
    if (!id || this.pending?.target?.id === id || this.pending?.options?.some(item => item.id === id)) {
      this.pending = null
    }
  }

  disconnect() {
    this.invalidate()
    this.live.beginTurn()
    this.live.prior = null
    this.realtime = {}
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
    this.realtime = { prior: this.realtime.statement }
    this.turnId = turnId
  }

  input({ turnId, turnGeneration, transcript, revision }) {
    if (this.closed || turnGeneration !== this.turns.turnGeneration) return
    if (revision || this.turnId !== turnId) this.beginTurn(turnId)
    let reply
    if (this.getFrontend()?.capabilities?.nativeDelegation) {
      reply = draftReply(this.pending, transcript)
      this.live.input({ turnId, turnGeneration, transcript }, reply)
    } else {
      this.realtime = realtimeInput(transcript, this.pending, this.realtime.prior)
      reply = this.realtime.reply
    }
    if (this.pending?.action === 'delete' && reply) {
      this.runtime.ingest?.skip(this, turnId)
    } else if (skip.test(transcript) || /忘掉|忘记|删除.{0,20}记忆/u.test(transcript)) {
      this.pending = null
      this.runtime.ingest?.skip(this, turnId)
      return
    }
    if (this.pending && (turnId === this.pending.turnId ? revision : !reply)) this.pending = null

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
    if (this.closed || !isCurrent()) return stale
    if (turnId && ['remember', 'update', 'delete', 'confirm', 'select'].includes(op?.action)) {
      const epoch = this.epoch
      op = await realtimeOperation(this, op, turnId)
      if (this.closed || epoch !== this.epoch || !isCurrent()) return stale
      if (needsConfirmation(this)) {
        const preview = this.preview()
        this.onStatus(memoryStatus(preview, turnId))
        return { ...preview, message: '仅听到附和，尚未执行。请用户明确确认。' }
      }
    }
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
    const controller = this.query = new AbortController()
    const ctx = this.context(controller.signal)
    const { action, query, content, choice } = op
    try {
      if (action === 'search') {
        this.pending = null
        const items = await this.runtime.search(ctx, query)
        if (!current()) return stale
        return { status: items.length ? 'found' : 'not_found', items: evidence(items) }
      }
      // A delegation can arrive before ASR. Never borrow another turn's "yes".
      if (!turnId) return clarify
      if (['skip', 'delete'].includes(action) || this.pending?.action === 'delete') {
        this.runtime.ingest?.skip(this, turnId)
      }
      // Qwen Live finishes local ASR after 2s idle. Reads need not wait.
      const text = await this.transcripts.transcript(turnId, 3000)
      if (!current()) return stale
      if (!text || turnId !== this.turns.committedTurnId || this.turns.userSpeaking) return clarify
      if (action === 'skip' || action === 'cancel' || skip.test(text)) {
        this.pending = null
        this.runtime.ingest?.skip(this, turnId)
        return { status: 'skipped', message: '本次不保存。' }
      }
      if (action === 'confirm' || action === 'select') {
        const draft = this.pending
        if (!draft || turnId === draft.turnId) return clarify
        const reply = draftReply(draft, text)
        if (action === 'select') {
          if (reply?.choice !== choice || !draft.options?.[choice - 1]) return clarify
          draft.target = draft.options[choice - 1]
          delete draft.options
          draft.turnId = turnId
          return this.preview()
        }
        if (draft.options) return clarify
        if (reply?.action !== 'confirm') return this.preview()
        return this.#confirm(draft, turnId)
      }
      this.pending = null
      let targets = []
      if (query) {
        targets = await this.runtime.locate(ctx, query)
        if (!current()) return stale
        if (!targets.length) return { status: 'not_found', message: '没有定位到目标，请补充信息。' }
      }
      this.pending = { action, content, query, turnId, target: targets[0], context: this.context() }
      if (targets.length > 1) this.pending.options = targets
      return this.preview()
    } catch {
      return current() ? { status: 'unavailable', message: '记忆服务暂时无法确认结果。' } : stale
    }
  }

  async #confirm(draft, turnId) {
    // Coalesce duplicate calls. Only a new user turn may retry an uncertain receipt.
    if (!draft.attempt || (!draft.inFlight && draft.attemptTurn !== turnId)) {
      this.onStatus({ turnId, status: 'saving', action: draft.action })
      draft.timestamp ??= Date.now()
      draft.inFlight = true
      draft.attempt = this.runtime.commit(draft.context, {
        action: draft.action, id: draft.target?.id,
        input: { content: draft.content, timestamp: draft.timestamp, source: 'user-confirmed' },
      }).catch(() => ({ ok: false })).finally(() => { draft.inFlight = false })
    }
    draft.attemptTurn = turnId
    const result = await draft.attempt
    if (!this.closed && this.turnId === turnId) {
      this.onStatus({ turnId, status: result.ok === true ? 'completed' : 'unconfirmed',
        action: draft.action, ok: result.ok === true })
    }
    if (result.ok !== true) return { status: 'unconfirmed', message: '尚未确认完成，可重试原操作。' }
    if (this.pending === draft) this.pending = null
    return { status: 'completed', action: draft.action }
  }

  preview() {
    const { action, content, target, options } = this.pending
    if (options) return { status: 'choose', items: evidence(options) }
    return { status: 'confirm_required', action, content, target: target?.content }
  }
}
