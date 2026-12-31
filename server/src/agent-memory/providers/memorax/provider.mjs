import { MemoraxClient } from './client.mjs'
import { previewBody, previewResult, previewResults } from './preview.mjs'

// Server messages can echo user input. Only log status codes and fixed labels.
function failureStatus(error) {
  if (Number.isInteger(error?.status)) return error.status
  if (error?.name === 'TimeoutError' || error?.cause?.name === 'TimeoutError') return 'timeout'
  return error?.name === 'AbortError' ? 'aborted' : 'network_error'
}

function memory(hit, userId) {
  if (hit.user_id !== userId) throw new Error('Memory owner mismatch')
  const summary = hit.object_type === 'summary'
  const id = summary ? hit.summary_id : hit.fact_id
  if (!id || !hit.memory) throw new Error('Invalid memory hit')
  const { metadata = {} } = hit
  return {
    id,
    content: hit.memory, metadata,
    source: metadata.source || 'memorax',
    timestamp: metadata.timestamp ?? Date.parse(hit.created_at),
  }
}

export class MemoraxProvider {
  constructor(options) {
    this.client = new MemoraxClient(options)
    this.logger = options.logger
    this.shutdown = new AbortController()
    this.polls = new Set()
    this.timestamps = new WeakMap()
  }

  loadContext(ctx) {
    return this.search(ctx, '用户长期偏好、称呼、表达习惯', { limit: 4, opening: true })
  }

  async search(ctx, query, { limit = 5, tokenLimit, opening = false } = {}) {
    if (!ctx.userId?.trim()) throw new Error('Missing memory owner')
    if (ctx.recall) ctx.recall.query = query
    let result
    try {
      const userId = this.client.ownerId(ctx.userId)
      const params = { user_id: userId, query, top_k: Math.min(50, limit) }
      if (this.client.preview) {
        if (tokenLimit != null) params.token_limit = tokenLimit
        result = await this.client.request(ctx, 'search', params)
        const items = previewResults(result, userId, opening)
        if (ctx.recall) ctx.recall.raw = { memories: result.memories, rendered_memories: result.rendered_memories }
        return items
      }
      result = await this.client.request(ctx, 'search', {
        ...params,
        mode: 'fast', output_mode: 'facts', sources: ['dialogue'],
      })
      if (result.status !== 'completed' || !Array.isArray(result.data)) throw new Error('Search unavailable')
      const hits = result.data.slice(0, limit)
      const items = hits.map(hit => memory(hit, userId))
      if (ctx.recall) ctx.recall.raw = hits
      return items
    } catch (error) {
      const status = result ? 'invalid_response' : failureStatus(error)
      if (status !== 'aborted') this.logger?.warn('agent_memory.memorax_search_failed', { status })
      throw error
    }
  }

  async write(ctx, path, body) {
    if (!ctx.userId?.trim()) return { ok: false, error: 'missing_user_id' }
    if (this.shutdown.signal.aborted) return { ok: false, error: 'closed' }
    try {
      const result = await this.client.write(ctx, path, { ...body, user_id: this.client.ownerId(ctx.userId) })
      if (this.client.preview && path === 'add') {
        if (result.status !== 'accepted') return previewResult(result, this.logger)
        this.track(ctx, result)
        return { ok: true, accepted: true, taskId: result.task_id }
      }
      const completed = ['success', 'completed'].includes(result.status)
      if (path === 'forget' && (result.status === 'not_found' || (completed && result.deleted_count === 0))) {
        return { ok: false, error: 'not_found', deletedCount: 0 }
      }
      if (!completed) {
        const status = ['partial', 'failed', 'cancelled'].includes(result.status) ? result.status : 'unknown'
        this.logger?.warn('agent_memory.memorax_write_failed', { path, status })
        return { ok: false, error: status }
      }
      if (path === 'forget') {
        return { ok: true, ...(result.deleted_count != null ? { deletedCount: result.deleted_count } : {}) }
      }
      const ids = (result.memory?.results || []).flatMap(group => group.fact_ids || [])
      return { ok: true, ...(ids.length ? { memoryIds: ids } : {}) }
    } catch (error) {
      if (this.client.preview && path === 'forget' && error.status === 405) {
        return { ok: false, error: 'unsupported' }
      }
      this.logger?.warn('agent_memory.memorax_write_failed', { path, status: failureStatus(error) })
      return { ok: false, error: 'unconfirmed' }
    }
  }

  track(ctx, accepted) {
    // Once accepted the job belongs to the provider, not to the voice turn.
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(this.client.pollTimeoutMs)])
    const job = this.client.poll({ ...ctx, signal }, accepted)
      .then(result => {
        const outcome = previewResult(result, this.logger)
        ctx.onSettled?.(outcome)
        return outcome
      })
      .catch(error => {
        if (!this.shutdown.signal.aborted) {
          const status = failureStatus(error)
          this.logger?.warn('agent_memory.memorax_write_failed', { path: 'add', status })
          ctx.onSettled?.({ ok: false, error: status })
        }
      })
      .finally(() => this.polls.delete(job))
    this.polls.add(job)
  }

  async close() {
    this.shutdown.abort()
    await Promise.allSettled(this.polls)
    await this.client.close()
  }

  async add(ctx, messages) {
    if (!ctx.requestId?.trim() || !ctx.sessionId?.trim()) return { ok: false, error: 'missing_identity' }
    // A retry of the same draft also needs identical timestamps.
    if (!this.timestamps.has(ctx)) this.timestamps.set(ctx, Date.now())
    return this.write(ctx, 'add', previewBody(ctx, messages, this.timestamps.get(ctx)))
  }

  remember(ctx, { content, source, timestamp, metadata }) {
    if (this.client.preview) return this.add(ctx, [{ role: 'user', content, timestamp }])
    timestamp ??= Date.now()
    return this.write(ctx, 'add', {
      session_id: ctx.sessionId, content_type: 'dialogue', mode: 'pre_summarized', add_only: false, async_mode: true,
      messages: [{ role: 'user', content, timestamp }], metadata: { ...metadata, source, timestamp },
    })
  }

  forget(ctx, query) {
    return this.write(ctx, 'forget', { query })
  }

  ingest(ctx, messages) {
    if (this.client.preview) return this.add(ctx, messages)
    return this.write(ctx, 'add', {
      session_id: ctx.sessionId, mode: 'default', content_type: 'dialogue', async_mode: true,
      messages: messages.map(({ role, content, timestamp = Date.now() }) => ({ role, content, timestamp })),
    })
  }
}
