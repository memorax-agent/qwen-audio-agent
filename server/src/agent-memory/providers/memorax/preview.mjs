import { createHash } from 'node:crypto'

function line(value) {
  if (typeof value === 'string') return value.trim()
  if (typeof value?.attribute !== 'string' || value.value == null) return ''
  const text = typeof value.value === 'string' ? value.value : JSON.stringify(value.value)
  return value.attribute + '：' + text
}

const preference = /^\[preference\]/iu
const history = /^\[history\]/iu

function candidate(hit, userId, opening) {
  if (hit.user_id != null && hit.user_id !== userId) throw new Error('Memory owner mismatch')
  if (!hit.id || !['summary', 'bucket'].includes(hit.type)) throw new Error('Invalid memory hit')
  const bucket = hit.type === 'bucket'
  const values = Array.isArray(hit.content) ? hit.content : [hit.content]
  const lines = values.flatMap(value => line(value).split('\n')).map(s => s.trim()).filter(Boolean)
  const name = bucket && hit.name ? '【' + hit.name + '】\n' : ''
  let content = lines.join('\n')
  if (bucket) {
    // Prioritize current preferences before the shared per-item evidence budget.
    const current = lines.filter(s => preference.test(s)).reverse()
    content = (opening ? current.slice(0, 5) : [
      ...current, ...lines.filter(s => history.test(s)), ...lines.filter(s => !preference.test(s) && !history.test(s)),
    ]).join('\n')
  }
  if (!content || (opening && !bucket)) return null
  return { id: hit.id, content: name + content, source: 'memorax', metadata: { candidate: true, type: hit.type } }
}

export function previewResults(result, userId, opening) {
  if (result?.status !== 'complete') throw new Error('Search unavailable')
  if (Array.isArray(result.memories) && result.memories.length) {
    return result.memories.map(hit => candidate(hit, userId, opening)).filter(Boolean)
  }
  const rendered = result.rendered_memories
  if (typeof rendered === 'string' && rendered.trim() && !opening) {
    const id = createHash('sha256').update(rendered).digest('hex')
    return [{ id, content: rendered, source: 'memorax', metadata: { candidate: true } }]
  }
  if (!Array.isArray(result.memories) && typeof rendered !== 'string') throw new Error('Invalid search result')
  return []
}

function milliseconds(value, fallback) {
  const n = Number(value)
  if (Number.isInteger(n) && n >= 1e12 && n < 1e13) return n
  if (Number.isInteger(n) && n >= 1e9 && n < 1e10) return n * 1000
  return fallback
}

export function previewBody(ctx, messages, timestamp) {
  return {
    user_id: ctx.userId, session_id: ctx.sessionId, record_id: ctx.requestId, async_mode: true,
    messages: messages.map(({ role, content, timestamp: time }, index) => ({
      message_id: ctx.requestId + '-m' + (index + 1), role, content, timestamp: milliseconds(time, timestamp),
    })),
  }
}

export function previewResult(result, logger) {
  const reports = result.materialization_report ?? []
  if (result.status !== 'success' || !Array.isArray(reports)
    || reports.some(r => ['failed', 'partial', 'cancelled', 'error'].includes(r.status))) {
    const status = ['failed', 'partial', 'cancelled'].includes(result.status) ? result.status
      : result.status === 'success' ? 'partial' : 'unknown'
    logger?.warn('agent_memory.memorax_write_failed', { path: 'add', status })
    return { ok: false, error: status }
  }
  const operations = result.memory?.operations ?? {}
  const counts = Object.fromEntries(['ADD', 'UPDATE', 'SKIP', 'UPSERT_BUCKET']
    .filter(key => Number.isInteger(operations[key])).map(key => [key, operations[key]]))
  logger?.info?.('agent_memory.memorax_write_completed', {
    operations: counts, buckets: reports.filter(r => r.status === 'success' && r.bucket_ids?.length).length,
  })
  return { ok: true }
}
