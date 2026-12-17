import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { projectFrontendConversation } from '../conversation/frontend-conversation-projection.mjs'

// Use ConversationSync's per-consumer high water mark. Restored journals never
// become new learning input. Keep a failed batch intact across subsequent skips.
export class MemoryIngest {
  constructor({ provider, conversationSync, logger }) {
    Object.assign(this, { provider, conversationSync, logger })
    this.lanes = new WeakMap()
    this.active = new Set()
  }

  lane({ ownerId, sessionId }) {
    const chat = this.conversationSync.state(ownerId, sessionId)
    if (!this.lanes.has(chat)) this.lanes.set(chat, { skipped: new Set() })
    return this.lanes.get(chat)
  }

  skip(identity, turnId) {
    const { skipped } = this.lane(identity)
    skipped.add(turnId)
    if (skipped.size > 256) skipped.delete(skipped.values().next().value)
  }

  flush(identity) {
    const lane = this.lane(identity)
    const batch = this.conversationSync.pendingRecords(identity, this)
    if (!batch.messages.length) return
    lane.next = batch.messages.at(-1).seq
    if (lane.running) return lane.running
    const drain = async () => {
      while (lane.next !== undefined) {
        const through = lane.next
        lane.next = undefined
        const snapshot = this.conversationSync.pendingRecords(identity, this)
        // The consumer cursor covers the whole snapshot. Wait for the next
        // completed response if a new, unfinished turn has already arrived.
        if (snapshot.messages.at(-1)?.seq > through && !lane.failed) return
        const entry = lane.failed || { batch: snapshot, requestId: randomUUID() }
        const { messages, consume, isCurrent } = entry.batch
        if (!isCurrent()) {
          lane.failed = null
          return
        }
        const payload = projectFrontendConversation(
          messages.filter(m => m.source !== 'agent-result'), { limit: messages.length },
        )
          .filter(m => ['user', 'assistant'].includes(m.role) && !lane.skipped.has(m.turnId) && m.content?.trim())
          .map(m => ({ role: m.role, content: m.content, timestamp: m.createdAt }))
        if (payload.length) {
          const ctx = { userId: identity.ownerId, sessionId: identity.sessionId, requestId: entry.requestId }
          let ok = false
          for (const wait of [0, 250, 1000]) {
            if (wait) await delay(wait)
            if (!isCurrent()) return
            try { ok = (await this.provider.ingest(ctx, payload)).ok } catch { ok = false }
            if (ok) break
          }
          if (!ok) {
            lane.failed = entry
            this.logger?.warn('agent_memory.ingest_failed', { count: payload.length })
            return
          }
        }
        consume()
        if (lane.failed) {
          lane.failed = null
          lane.next ??= through
        }
      }
    }
    // A skipped-only batch can drain synchronously. A close in the same
    // event loop turn can still enqueue another snapshot before cleanup.
    const run = async () => {
      try {
        do { await drain() } while (lane.next !== undefined && !lane.failed)
      } finally {
        this.active.delete(lane.running)
        lane.running = null
      }
    }
    lane.running = run()
    this.active.add(lane.running)
    return lane.running
  }
}
