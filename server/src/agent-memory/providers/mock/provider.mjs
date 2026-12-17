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

// Only the mock approximates topics. Keep separate objects and preference
// dimensions distinct, even if they share a location or a travel keyword.
function normalize(text) {
  return text.toLowerCase().replace(/[\s，,。！!？?]+/gu, '').replace(/^我[的把]?/u, '').replace(/门禁卡/gu, '门卡')
}

function topic(text) {
  const value = normalize(text)
  const location = /^(.+?)(?:的)?(?:位置(?:是|在)|放到|放在|挪到|移到|存放于|在).+$/u.exec(value)
  if (location) return { subject: location[1], kind: '位置' }
  const preference = /^(.*?)(?:优先|首选|偏好|默认)(.+)$/u.exec(value)
  if (preference) {
    const kind = /航/u.test(preference[2]) ? '航司'
      : /靠窗|过道/u.test(preference[2]) ? '座位' : '偏好'
    return { subject: preference[1], kind }
  }
  return { subject: value, kind: '' }
}

function matches(content, query) {
  const scope = normalize(query).replace(/^关于/u, '').replace(/(?:的)?(?:相关)?(?:记忆|记录)$/u, '')
  if (!scope) return false
  const { subject, kind } = topic(content)
  const target = scope.replace(/(?:的)?(?:存放位置|位置|放置地点|偏好|习惯)$/u, '')
  if (!target) return scope === '偏好' && isPreference({ content })
  if (kind === '位置') return subject.includes(target) && !/偏好|习惯/u.test(scope)
  if (/位置|地点/u.test(scope)) return false
  return normalize(content).includes(target)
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
    const normalized = normalize(query)
    const words = terms(normalized)
    return [...items.values()].map(item => {
      const content = normalize(item.content)
      let score = normalized && content.includes(normalized) ? 10 : 0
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
      const { subject, kind } = topic(input.content)
      const existing = [...items.values()].find(item => {
        const other = topic(item.content)
        return subject === other.subject && kind === other.kind
      })
      const id = existing?.id ?? randomUUID()
      if (!existing || normalize(existing.content) !== normalize(input.content)) {
        items.set(id, { timestamp: Date.now(), ...input, id })
      }
      return { ok: true, memoryIds: [id] }
    })
  }

  forget(ctx, query) {
    return this.mutate(ctx, items => {
      let deletedCount = 0
      for (const [id, item] of items) {
        if (matches(item.content, query)) {
          items.delete(id)
          deletedCount++
        }
      }
      return deletedCount ? { ok: true, deletedCount } : { ok: false, error: 'not_found', deletedCount }
    })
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
