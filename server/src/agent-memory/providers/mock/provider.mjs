import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

// Deterministic fixtures for the two pilot scenarios. No semantic model or storage.
const travel = /出差|行程|出行|航班|机票|高铁|旅行|东航|靠窗|flight|travel/i

function isPreference({ content, metadata }) {
  return metadata?.type === 'preference'
    || /优先|偏好|喜欢|习惯|通常|经常|默认|称呼|叫我|过敏|忌口|靠窗|直接给|prefer|always|call me/i.test(content)
}

function terms(text) {
  const result = new Set(text.toLowerCase().match(/[a-z0-9]+/g) || [])
  for (const word of text.match(/[\p{Script=Han}]+/gu) || []) {
    for (let i = 1; i < word.length; i++) result.add(word.slice(i - 1, i + 1))
  }
  return result
}

export class MockMemoryProvider {
  constructor({ delayMs = 0 } = {}) {
    this.delayMs = delayMs
    this.users = new Map()
  }

  async state({ userId, signal }) {
    signal?.throwIfAborted()
    if (this.delayMs) await delay(this.delayMs, undefined, { signal })
    if (!this.users.has(userId)) this.users.set(userId, { items: new Map(), receipts: new Map() })
    return this.users.get(userId)
  }

  async loadContext(ctx) {
    const { items } = await this.state(ctx)
    return [...items.values()].filter(isPreference).slice(-5)
  }

  async search(ctx, query, { limit = 5 } = {}) {
    const { items } = await this.state(ctx)
    const words = terms(query)
    return [...items.values()].map(item => {
      const content = item.content.toLowerCase()
      let score = content.includes(query.toLowerCase()) ? 10 : 0
      for (const term of words) if (content.includes(term)) score++
      if (travel.test(query) && travel.test(content) && isPreference(item)) score++
      return { item, score }
    }).filter(m => m.score > 0)
      .sort((a, b) => b.score - a.score || b.item.timestamp - a.item.timestamp)
      .slice(0, limit).map(m => m.item)
  }

  async mutate(ctx, change) {
    const { items, receipts } = await this.state(ctx)
    if (receipts.has(ctx.requestId)) return receipts.get(ctx.requestId)
    const result = change(items)
    receipts.set(ctx.requestId, result)
    return result
  }

  remember(ctx, input) {
    return this.mutate(ctx, items => {
      const id = randomUUID()
      items.set(id, { timestamp: Date.now(), ...input, id })
      return { ok: true, memoryIds: [id] }
    })
  }

  update(ctx, id, input) {
    return this.mutate(ctx, items => {
      if (!items.has(id)) return { ok: false, error: 'not_found' }
      items.set(id, { timestamp: Date.now(), ...input, id })
      return { ok: true, memoryIds: [id] }
    })
  }

  delete(ctx, id) {
    return this.mutate(ctx, items => items.delete(id)
      ? { ok: true, memoryIds: [id] }
      : { ok: false, error: 'not_found' })
  }

  ingest(ctx, messages) {
    return this.mutate(ctx, items => {
      const memoryIds = []
      for (const { role, content, timestamp } of messages) {
        if (role !== 'user') continue
        const id = randomUUID()
        items.set(id, { id, content, timestamp, source: 'dialogue' })
        memoryIds.push(id)
      }
      return { ok: true, memoryIds }
    })
  }
}
