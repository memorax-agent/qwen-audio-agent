import { setTimeout as delay } from 'node:timers/promises'
import { Agent } from 'undici'

// A virtual host can sit one level below the TLS gateway. Keep the request
// URL and Host intact, and authenticate the explicitly configured parent.
function gatewayAgent(url, servername) {
  const { protocol, hostname } = new URL(url)
  const parent = hostname.split('.').slice(1).join('.')
  if (protocol !== 'https:' || !parent.includes('.') || servername !== parent) {
    throw new Error('MEMORAX_TLS_SERVERNAME requires an HTTPS virtual host under that gateway')
  }
  return new Agent({ connect: { servername, rejectUnauthorized: true } })
}

export class MemoraxClient {
  constructor({ baseUrl, apiKey, tlsServername, namespace = '', fetchImpl = fetch, timeoutMs = 10000, pollMs,
    apiMode = 'default', platform = 'memory', pollTimeoutMs = 60000, waitForCompletion = false }) {
    if (!baseUrl || !apiKey) throw new Error('MEMORAX_BASE_URL and MEMORAX_API_KEY are required')
    if (!['default', 'preview'].includes(apiMode)) throw new Error('MEMORAX_API_MODE must be default or preview')
    this.preview = apiMode === 'preview'
    if (namespace && !/^[a-zA-Z0-9-]{1,48}$/.test(namespace)) throw new Error('Invalid MEMORAX_NAMESPACE')
    this.namespace = namespace
    this.url = baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1/memories/'
    if (tlsServername) this.dispatcher = gatewayAgent(this.url, tlsServername)
    this.headers = { Authorization: 'Token ' + apiKey, 'Content-Type': 'application/json' }
    if (this.preview) this.headers['X-Platform'] = platform
    this.fetch = fetchImpl
    this.timeoutMs = timeoutMs
    this.pollMs = pollMs ?? (this.preview ? 500 : 150)
    this.pollTimeoutMs = pollTimeoutMs
    this.waitForCompletion = waitForCompletion
    // The draft retains its context for retries. Resume polling an accepted
    // task without issuing another mutation or extending the draft lifetime.
    this.acceptedWrites = new WeakMap()
  }

  // Personal gateways can all use the same local owner name in a shared project.
  ownerId(owner) {
    return this.namespace ? this.namespace + '_' + owner : owner
  }

  close() {
    return this.dispatcher?.destroy()
  }

  async request(ctx, path, body) {
    const signal = AbortSignal.timeout(this.timeoutMs)
    const response = await this.fetch(this.url + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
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
        return { status: 'pending', task_id: task }
      }
      throw Object.assign(new Error('Memorax HTTP ' + response.status), { status: response.status })
    }
    const result = reply.success === true ? reply.data : reply
    if (this.preview && path === 'add') {
      if (response.status === 202 && (result?.status !== 'accepted' || !result.task_id)) {
        throw new Error('Invalid acceptance receipt')
      }
      if (response.status !== 202 && result?.status === 'accepted') return { ...result, status: 'pending' }
    }
    return result
  }

  async write(ctx, path, body) {
    const deadline = AbortSignal.timeout(this.preview ? this.pollTimeoutMs : this.timeoutMs)
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, deadline]) : deadline
    const scope = { ...ctx, signal }
    const previous = this.acceptedWrites.get(ctx)
    const accepted = previous?.path === path && previous.requestId === ctx.requestId
      ? previous.accepted : await this.request(scope, path, body)
    if (this.preview && path === 'add' && !this.waitForCompletion && accepted.status === 'accepted'
      && accepted.task_id) return accepted
    if (accepted?.task_id) this.acceptedWrites.set(ctx, { path, requestId: ctx.requestId, accepted })
    const result = await this.poll(scope, accepted)
    this.acceptedWrites.delete(ctx)
    return result
  }

  async poll(ctx, accepted) {
    const { signal } = ctx
    let result = accepted
    let interval = this.pollMs
    let failures = 0
    while (['accepted', 'processing', 'pending'].includes(result.status)) {
      if (!accepted.task_id) throw new Error('Missing task ID')
      await delay(interval, undefined, { signal })
      if (this.preview) interval = Math.min(interval * 2, 2000)
      try {
        const task = encodeURIComponent(accepted.task_id)
        const path = this.preview ? 'add/status/' + task + '?user_id=' + encodeURIComponent(this.ownerId(ctx.userId)) : 'status/' + task
        result = await this.request(ctx, path)
        failures = 0
      } catch (error) {
        // Retry only the status read. A second POST may enqueue a duplicate.
        if (signal.aborted || ++failures > 2
          || (error.status < 500 && error.status !== 429)) throw error
      }
    }
    return result
  }
}
