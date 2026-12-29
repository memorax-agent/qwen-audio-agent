import { groundedOperation, userOperation } from './delegation.mjs'
import { memoryStatus, receipt } from './feedback.mjs'

const operationKey = op => op.action === 'search' ? 'search:' + op.query.trim().replace(/的?位置$/u, '') : 'write'
const ignored = { current: () => false }

export class LiveMemory {
  constructor(session) {
    this.session = session
    this.reset()
  }

  reset() {
    this.prior = null
    this.statement = null
    this.seen = new Set()
    this.seenByTurn = new Map()
    this.routes = new Map()
  }

  beginTurn({ continuous = false } = {}) {
    this.prior = this.statement
    this.statement = null
    if (continuous) return
    this.seen = new Set()
    this.routes = new Map()
  }

  #seenFor(turnId, continuous) {
    if (!continuous) return this.seen
    const key = turnId || ''
    let scope = this.seenByTurn.get(key)
    if (!scope) {
      scope = new Set()
      this.seenByTurn.set(key, scope)
      if (this.seenByTurn.size > 32) this.seenByTurn.delete(this.seenByTurn.keys().next().value)
    }
    return scope
  }

  // The cloud may answer a confirmation without creating a new delegation.
  // Prefer an already-bound current request, otherwise reuse the draft's
  // connection-bound reply channel. An ACK never indicates speech playback.
  input(context, reply) {
    const draft = this.session.pending
    this.statement = userOperation(context.transcript, draft || this.prior)
    if (!draft?.delivery || draft.turnId === context.turnId) return
    const op = reply || this.statement
    if (!op) return
    if (!reply && !['cancel', 'skip'].includes(op.action) && !/不对|说错|改成|改为|更正|应该是/u.test(context.transcript)) return
    const seen = this.#seenFor(context.turnId, this.session.isContinuousDuplex?.() === true)
    if (seen.has('write')) return
    const { deliver, event } = draft.delivery
    this.run(op, event, context, deliver).then(deliver).catch(() => {
      this.session.runtime.logger?.warn('agent_memory.delivery_failed')
    })
  }

  intercept(event, context, deliver) {
    const { runtime, pending, turns } = this.session
    const continuous = this.session.isContinuousDuplex?.() === true
    const generation = context.turnGeneration ?? turns.turnGeneration
    const scope = this.#seenFor(context.turnId, continuous)
    const current = () => (continuous || scope === this.seen) && !this.session.closed && generation === turns.turnGeneration
    const routeKey = continuous ? `${context.turnId || ''}\0${event.input?.objective || ''}` : event.input?.objective
    const single = !event.additions?.length
    const route = single && this.routes.has(routeKey) ? this.routes.get(routeKey) : runtime.router.route(event, pending)
    if (!route) return null
    if (!current()) return Promise.resolve(ignored)
    if (single) {
      this.routes.set(routeKey, route)
      if (this.routes.size > 64) this.routes.delete(this.routes.keys().next().value)
    }
    const start = op => {
      if (!current()) return ignored
      return op ? this.run(op, event, context, deliver) : null
    }
    return route.then ? route.then(start) : Promise.resolve(start(route))
  }

  async run(op, event, context, deliver) {
    const { session } = this
    const { runtime, turns } = session
    const continuous = session.isContinuousDuplex?.() === true
    const generation = context.turnGeneration ?? turns.turnGeneration
    const { turnId } = context
    const seen = this.#seenFor(turnId, continuous)
    const current = () => (continuous || seen === this.seen) && !session.closed && generation === turns.turnGeneration
    const started = performance.now()
    const fields = { action: op.action, delegationId: event.delegationId, turnId }
    if (!turnId && op.action !== 'search') {
      return { kind: 'result', content: receipt({ status: 'clarify' }), current }
    }
    const key = operationKey(op)
    if (seen.has(key)) {
      runtime.logger?.info('agent_memory.duplicate', fields)
      return ignored
    }
    seen.add(key)
    runtime.logger?.info('agent_memory.delegated', fields)
    if (key === 'write') {
      const epoch = session.epoch
      const text = await session.transcripts.transcript(turnId, 3000)
      if (!current() || epoch !== session.epoch) return ignored
      op = groundedOperation(op, text, session.pending, this.prior)
      fields.action = op.action
    }
    let recordOutput
    const operation = session.handleOperation(op, {
      turnId, isCurrent: current, callId: event.delegationId,
      observeOutput: write => { recordOutput = write },
    })
    const epoch = session.epoch
    const output = await operation
    const valid = () => current() && output.status !== 'cancelled'
      && (output.status === 'completed' || output.status === 'accepted' || session.epoch === epoch)
    if (!valid()) {
      recordOutput?.(null)
      return ignored
    }
    const content = receipt(output)
    recordOutput?.(content)
    if (deliver && output.status === 'confirm_required') {
      session.pending.delivery = { deliver, event: { delegationId: event.delegationId } }
    }
    const status = memoryStatus(output, turnId)
    if (status) session.onStatus(status)
    runtime.logger?.info('agent_memory.result_ready', {
      ...fields, status: output.status, durationMs: Math.round(performance.now() - started),
    })
    return { kind: 'result', content, current: valid,
      onReceipt: result => runtime.logger?.info('agent_memory.delivery', {
        ...fields, accepted: result?.accepted === true, durationMs: Math.round(performance.now() - started),
      }) }
  }
}
