import { MemoraxClient } from './client.mjs'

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
  }

  loadContext(ctx) {
    return this.search(ctx, '用户长期偏好、称呼、表达习惯', { limit: 4 })
  }

  async search(ctx, query, { limit = 5 } = {}) {
    const result = await this.client.request(ctx, 'search', {
      user_id: ctx.userId, query, top_k: Math.min(50, limit),
      mode: 'fast', output_mode: 'facts', sources: ['dialogue'],
    })
    if (result.status !== 'completed' || !Array.isArray(result.data)) throw new Error('Search unavailable')
    return result.data.slice(0, limit).map(hit => memory(hit, ctx.userId))
  }

  async write(ctx, path, body) {
    if (!ctx.userId?.trim()) return { ok: false, error: 'missing_user_id' }
    try {
      const result = await this.client.write(ctx, path, { ...body, user_id: ctx.userId })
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
      // Only fixed endpoint names and status codes. Server messages can echo input.
      const status = Number.isInteger(error?.status) ? error.status
        : error?.name === 'TimeoutError' || error?.cause?.name === 'TimeoutError' ? 'timeout'
          : error?.name === 'AbortError' ? 'aborted' : 'network_error'
      this.logger?.warn('agent_memory.memorax_write_failed', { path, status })
      return { ok: false, error: 'unconfirmed' }
    }
  }

  remember(ctx, { content, source, timestamp = Date.now(), metadata }) {
    return this.write(ctx, 'add', {
      session_id: ctx.sessionId, content_type: 'dialogue', mode: 'pre_summarized', add_only: false, async_mode: true,
      messages: [{ role: 'user', content, timestamp }], metadata: { ...metadata, source, timestamp },
    })
  }

  forget(ctx, query) {
    return this.write(ctx, 'forget', { query })
  }

  ingest(ctx, messages) {
    return this.write(ctx, 'add', {
      session_id: ctx.sessionId, mode: 'default', content_type: 'dialogue', async_mode: true,
      messages: messages.map(({ role, content, timestamp = Date.now() }) => ({ role, content, timestamp })),
    })
  }
}
