import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { resolve, isAbsolute } from 'node:path'
import { createHash } from 'node:crypto'
import { associatePanes, readPanes } from './tmux.mjs'
import { CodexConnection } from './connection.mjs'

const approvalMethods = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'])
const validId = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }) }

export class NativeCodexSessions {
  constructor({ socketPath, paneSocket, ownerId, stateDirectory, connectionFactory = path => new CodexConnection(path) }) {
    for (const path of [socketPath, paneSocket]) {
      if (path && (!isAbsolute(path) || path.includes('\0') || path.includes(':'))) {
        throw new TypeError('Codex sockets must use absolute local Unix socket paths')
      }
    }
    Object.assign(this, { socketPath, paneSocket, ownerId, connectionFactory })
    this.attached = new Set()
    this.permissions = new Map()
    this.chains = new Map()
    this.receipts = {}
    this.statePath = resolve(stateDirectory, 'codex-native-receipts.json')
    if (socketPath && existsSync(this.statePath)) this.receipts = JSON.parse(readFileSync(this.statePath, 'utf8'))
    this.timer = setInterval(() => {
      for (const id of this.attached) {
        if (!this.chains.has(id) && this.pending(id).length) this.serial(id, () => this.startQueued(id)).catch(() => {})
      }
    }, 2000)
    this.timer.unref()
  }

  authorize(identity) {
    if (!this.socketPath) fail('Native Codex sessions are disabled. Configure QWEN_AUDIO_CODEX_SOCKET on the Gateway host.', 404)
    if (!this.ownerId || identity?.ownerId !== this.ownerId) fail('This identity cannot access host Codex sessions', 403)
    if (this.closed) fail('Native Codex sessions are closed', 503)
  }

  save() {
    mkdirSync(resolve(this.statePath, '..'), { recursive: true, mode: 0o700 })
    writeFileSync(`${this.statePath}.tmp`, JSON.stringify(this.receipts), { mode: 0o600 })
    renameSync(`${this.statePath}.tmp`, this.statePath)
  }

  serial(id, action) {
    const next = (this.chains.get(id) || Promise.resolve()).catch(() => {}).then(action)
    this.chains.set(id, next)
    next.finally(() => { if (this.chains.get(id) === next) this.chains.delete(id) }).catch(() => {})
    return next
  }

  async connection() {
    if (this.closed) fail('Native Codex sessions are closed', 503)
    if (this.client) return this.client
    if (!this.connecting) this.connecting = (async () => {
      const client = this.connectionFactory(this.socketPath)
      client.on('disconnected', () => {
        if (this.client === client) this.client = null
        this.attached.clear()
        this.permissions.clear()
      })
      client.on('message', message => {
        if (message.method === 'serverRequest/resolved') this.permissions.delete(String(message.params?.requestId))
        else if (message.id != null && this.attached.has(message.params?.threadId)) {
          this.permissions.set(String(message.id), message)
        }
      })
      await client.connect()
      if (this.closed) { client.close(); throw new Error('Native Codex sessions are closed') }
      this.client = client
      return client
    })().finally(() => { this.connecting = null })
    return this.connecting
  }

  async list(identity) {
    this.authorize(identity)
    const client = await this.connection()
    const ids = []
    let cursor
    do {
      const page = await client.rpc('thread/loaded/list', { limit: 100, ...(cursor ? { cursor } : {}) })
      ids.push(...page.data)
      cursor = page.nextCursor
    } while (cursor)
    const panes = readPanes(this.paneSocket).catch(() => [])
    const sessions = await Promise.all(ids.map(async id => {
      try {
        const { thread } = await client.rpc('thread/read', { threadId: id, includeTurns: false })
        if (!thread.parentThreadId && thread.canAcceptDirectInput !== false) return {
          id: thread.id, name: thread.name || thread.id, cwd: thread.cwd,
          updatedAt: thread.updatedAt, model: thread.model,
          status: thread.status, attached: this.attached.has(thread.id),
        }
      } catch (error) { if (!/not found|not loaded/i.test(error.message)) throw error }
    }))
    return { sessions: associatePanes(sessions.filter(Boolean), await panes) }
  }

  async requireThread(id) {
    if (!validId(id)) fail('Invalid thread ID')
    const client = await this.connection()
    const { thread } = await client.rpc('thread/read', { threadId: id, includeTurns: false })
    if (thread.parentThreadId || thread.canAcceptDirectInput === false) fail('This thread cannot accept direct input')
    if (!this.attached.has(id)) fail('Attach to the session first', 409)
    return { client, thread }
  }

  async execute(id, action, body, identity) {
    this.authorize(identity)
    if (!validId(id)) fail('Invalid thread ID')
    return this.serial(id, async () => {
      if (action === 'attach') {
        if (this.attached.has(id)) {
          await this.requireThread(id)
          return { attached: true }
        }
        const { sessions } = await this.list(identity)
        if (!sessions.some(session => session.id === id)) fail('Session is not loaded in the shared daemon', 404)
        const client = await this.connection()
        // Mark before resume so approval requests arriving during subscription are retained.
        this.attached.add(id)
        try { await client.rpc('thread/resume', { threadId: id, excludeTurns: true }) }
        catch (error) { this.attached.delete(id); throw error }
        return { attached: true }
      }
      const { client } = await this.requireThread(id)
      if (action === 'detach') {
        await client.rpc('thread/unsubscribe', { threadId: id })
        this.attached.delete(id)
        for (const [key, request] of this.permissions) if (request.params?.threadId === id) this.permissions.delete(key)
        return { attached: false }
      }
      if (action === 'send') {
        if (!validId(body.requestId) || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 32000) fail('A request ID and 1–32000 characters of text are required')
        const key = `${id}:${body.requestId}`
        const hash = createHash('sha256').update(body.text).digest('hex')
        if (this.receipts[key]) {
          if (this.receipts[key].hash !== hash) fail('Request ID already used for different content', 409)
          return { ...this.receipts[key] }
        }
        const receipt = this.receipts[key] = { threadId: id, hash, status: 'unconfirmed' }
        this.save() // durable intent before any external write; never replay an unknown outcome
        try {
          const { queuedSubmission } = await client.rpc('thread/queue/add', {
            threadId: id, clientUserMessageId: `qwaudio-${body.requestId}`,
            input: [{ type: 'text', text: body.text, text_elements: [] }],
          })
          Object.assign(receipt, { status: 'queued', queueId: queuedSubmission.id })
          this.save()
          await this.startQueued(id)
        } catch (error) { return { ...receipt, error: error.message } }
        return { ...receipt }
      }
      if (action === 'cancel') {
        for (const receipt of Object.values(this.receipts)) {
          if (receipt.threadId !== id || receipt.status !== 'queued') continue
          try { await client.rpc('thread/queue/delete', { threadId: id, queuedSubmissionId: receipt.queueId }) }
          catch (error) { if (!/not found|does not exist/i.test(error.message)) throw error }
          receipt.status = 'cancelled'
          this.save()
        }
        const page = await client.rpc('thread/turns/list', { threadId: id, limit: 1, sortDirection: 'desc', itemsView: 'summary' })
        const turn = page.data?.[0]
        if (turn?.status === 'inProgress') await client.rpc('turn/interrupt', { threadId: id, turnId: turn.id })
        return { cancelled: true }
      }
      if (action === 'permission') {
        if (!['accept', 'decline'].includes(body.decision)) fail('An explicit accept or decline decision is required')
        const request = this.permissions.get(String(body.requestId))
        if (!request || request.params?.threadId !== id) fail('Permission request has expired', 409)
        if (!approvalMethods.has(request.method)) fail('Handle this request in the original terminal', 409)
        client.respond(request.id, { decision: body.decision })
        this.permissions.delete(String(request.id))
        return { submitted: true }
      }
      fail('Unknown session action')
    })
  }

  pending(id) {
    return Object.values(this.receipts).filter(r => r.threadId === id && r.status === 'queued')
  }

  async startQueued(id) {
    const { client, thread } = await this.requireThread(id)
    if (thread.status?.type !== 'idle') return
    const page = await client.rpc('thread/queue/list', { threadId: id })
    // The native terminal may have picked up a queued message before our poll.
    // A missing entry does not prove completion. Never submit it again.
    const available = new Set(page.data.map(entry => entry.id))
    for (const item of this.pending(id)) {
      if (!available.has(item.queueId)) {
        item.status = 'dequeued'
        this.save()
      }
    }
    const first = page.data?.[0]
    const receipt = Object.values(this.receipts).find(item => item.threadId === id && item.status === 'queued' && item.queueId === first?.id)
    if (!receipt) return // Never jump ahead of terminal-originated work.
    receipt.status = 'start-unconfirmed'
    this.save()
    await client.rpc('thread/queue/start', { threadId: id, queuedSubmissionId: first.id })
    receipt.status = 'started'
    this.save()
  }

  async history(id, cursor, identity, revision) {
    this.authorize(identity)
    const { client, thread } = await this.requireThread(id)
    if (cursor && (typeof cursor !== 'string' || cursor.length > 2048)) fail('Invalid history cursor')
    const [page, latest] = await Promise.all([
      client.rpc('thread/items/list', { threadId: id, limit: 50, sortDirection: 'desc', ...(cursor ? { cursor } : {}) }),
      cursor ? null : client.rpc('thread/turns/list', { threadId: id, limit: 1, sortDirection: 'desc', itemsView: 'summary' }),
    ])
    const turn = latest?.data?.[0]
    const snapshot = {
      thread: { id, status: thread.status, model: thread.model, name: thread.name, cwd: thread.cwd },
      turn: turn && { id: turn.id, status: turn.status, error: turn.error?.message },
      queued: this.pending(id).map(r => r.queueId),
      items: page.data.map(displayItem).filter(Boolean), nextCursor: page.nextCursor,
      permissions: [...this.permissions.values()].filter(request => request.params?.threadId === id).map(request => ({
        id: String(request.id), method: request.method, params: request.params, actionable: approvalMethods.has(request.method),
      })),
    }
    const digest = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
    if (!cursor && revision === digest) return { unchanged: true, revision }
    // A long turn can fill the latest page with tool calls. Fetch bounded
    // context on first open, without resending those pages on every poll.
    if (!cursor && !revision) {
      for (let n = 0; n < 2 && snapshot.nextCursor && !snapshot.items.some(row => row.item.type === 'userMessage'); n++) {
        if (page.data.length < 50 || JSON.stringify(snapshot).length > 160000) break
        const older = await client.rpc('thread/items/list', {
          threadId: id, limit: 50, sortDirection: 'desc', cursor: snapshot.nextCursor,
        })
        snapshot.items.push(...older.data.map(displayItem).filter(Boolean))
        snapshot.nextCursor = older.nextCursor
      }
    }
    return { ...snapshot, revision: digest }
  }

  close() {
    this.closed = true
    clearInterval(this.timer)
    this.client?.close()
    this.attached.clear()
    this.permissions.clear()
  }
}


// Only forward fields rendered by the chat. Never include raw reasoning,
// tool payloads, binary attachments or the daemon's internal thread metadata.
function displayItem(entry) {
  const item = entry.item || entry
  if (item.type === 'reasoning') return null
  const { id, type, status, exitCode, durationMs } = item
  const view = { id, type, status, exitCode, durationMs }
  if (type === 'userMessage') {
    view.content = (item.content || []).map(part => part.type === 'text'
      ? { type: 'text', text: part.text } : { type: part.type })
  } else if (type === 'agentMessage' || type === 'plan' || !type) {
    view.text = item.text
    view.phase = item.phase
  } else if (type === 'commandExecution') {
    view.command = clip(item.command, 1200)
    view.aggregatedOutput = clip(item.aggregatedOutput, 3000)
  } else if (type === 'fileChange') {
    view.changes = item.changes?.slice(0, 16).map(change => ({ path: change.path, diff: clip(change.diff, 1500) }))
  } else {
    view.label = clip(item.tool || item.query || item.name, 200)
  }
  return { turnId: entry.turnId, startedAtMs: entry.startedAtMs ?? item.startedAtMs, item: view }
}

function clip(text, limit) {
  if (typeof text !== 'string') return undefined
  return text.length > limit ? text.slice(0, limit) + '…' : text
}
