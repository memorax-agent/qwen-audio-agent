import { setTimeout as delay } from 'node:timers/promises'

export class MemoraxClient {
  constructor({ baseUrl, apiKey, fetchImpl = fetch, timeoutMs = 10000, pollMs = 150 }) {
    if (!baseUrl || !apiKey) throw new Error('MEMORAX_BASE_URL and MEMORAX_API_KEY are required')
    this.url = baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1/memories/'
    this.headers = { Authorization: 'Token ' + apiKey, 'Content-Type': 'application/json' }
    this.fetch = fetchImpl
    this.timeoutMs = timeoutMs
    this.pollMs = pollMs
    // The draft retains its context for retries. Resume polling an accepted
    // task without issuing another mutation or extending the draft lifetime.
    this.acceptedWrites = new WeakMap()
  }

  async request(ctx, path, body) {
    const signal = AbortSignal.timeout(this.timeoutMs)
    const response = await this.fetch(this.url + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...this.headers, 'X-Request-ID': ctx.requestId },
      signal: ctx.signal ? AbortSignal.any([ctx.signal, signal]) : signal,
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const reply = await response.json().catch(error => {
      if (error.name !== 'SyntaxError') throw error
      throw Object.assign(new Error('Invalid Memorax response'), { status: response.status })
    })
    if (!response.ok || reply?.success === false) {
      // A 503 may still carry a task reference. Verify it instead of re-posting.
      const task = reply?.error?.details?.task_id
      if (response.status === 503 && task && body && path !== 'search') {
        return { status: 'accepted', task_id: task }
      }
      throw Object.assign(new Error('Memorax HTTP ' + response.status), { status: response.status })
    }
    return reply.success === true ? reply.data : reply
  }

  async write(ctx, path, body) {
    const deadline = AbortSignal.timeout(this.timeoutMs)
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, deadline]) : deadline
    const scope = { ...ctx, signal }
    const previous = this.acceptedWrites.get(ctx)
    const accepted = previous?.path === path && previous.requestId === ctx.requestId
      ? previous.accepted : await this.request(scope, path, body)
    let result = accepted
    let failures = 0
    while (['accepted', 'processing', 'pending'].includes(result.status)) {
      if (!accepted.task_id) throw new Error('Missing task ID')
      if (result === accepted) this.acceptedWrites.set(ctx, { path, requestId: ctx.requestId, accepted })
      await delay(this.pollMs, undefined, { signal })
      try {
        result = await this.request(scope, 'status/' + encodeURIComponent(accepted.task_id))
        failures = 0
      } catch (error) {
        // Retry only the status read. A second POST may enqueue a duplicate.
        if (signal.aborted || ++failures > 2
          || (error.status < 500 && error.status !== 429)) throw error
      }
    }
    this.acceptedWrites.delete(ctx)
    return result
  }
}
