import { EventEmitter } from 'node:events'
import WebSocket from 'ws'

// A second client of an existing daemon; never starts or owns Codex.
export class CodexConnection extends EventEmitter {
  constructor(socketPath, { timeoutMs = 15000 } = {}) {
    super()
    this.socketPath = socketPath
    this.timeoutMs = timeoutMs
    this.pending = new Map()
    this.nextId = 0
  }

  async connect() {
    const ws = this.ws = new WebSocket(`ws+unix://${this.socketPath}:/`)
    ws.on('error', () => {})
    ws.on('message', bytes => {
      let message
      try { message = JSON.parse(bytes) } catch { return }
      if (message.id != null && !message.method) {
        const pending = this.pending.get(message.id)
        if (!pending) return
        clearTimeout(pending.timer)
        this.pending.delete(message.id)
        if (message.error) pending.reject(new Error(message.error.message))
        else pending.resolve(message.result)
      } else if (message.method) this.emit('message', message)
    })
    ws.on('close', () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer)
        pending.reject(new Error('Codex disconnected; outcome unknown. Check the original session before retrying.'))
      }
      this.pending.clear()
      this.emit('disconnected')
    })
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { ws.terminate(); reject(new Error('Codex connection timeout')) }, this.timeoutMs)
      ws.once('open', () => { clearTimeout(timer); resolve() })
      ws.once('error', error => { clearTimeout(timer); reject(error) })
    })
    try {
      await this.rpc('initialize', {
        clientInfo: { name: 'qwen_audio_native_sessions', title: 'Qwen Audio native sessions', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      })
      ws.send(JSON.stringify({ method: 'initialized' }))
    } catch (error) { this.close(); throw error }
    return this
  }

  rpc(method, params = {}) {
    if (this.ws?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Codex is disconnected'))
    return new Promise((resolve, reject) => {
      const id = ++this.nextId
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Codex ${method} timeout; outcome unknown. Do not automatically retry.`))
      }, this.timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  respond(id, result) {
    if (this.ws?.readyState !== WebSocket.OPEN) throw new Error('Codex is disconnected')
    this.ws.send(JSON.stringify({ id, result }))
  }

  close() { this.ws?.close() }
}
