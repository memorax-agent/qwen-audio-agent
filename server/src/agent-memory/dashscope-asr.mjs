import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'

const DEFAULT_INFERENCE_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference'
const DEFAULT_ASR_MODEL = 'paraformer-realtime-v2'
const MAX_PENDING_AUDIO_BYTES = 16000 * 2 * 2 // 2 seconds of 16kHz PCM16

export class DashScopeStreamingAsr {
  constructor({
    apiKey,
    url = DEFAULT_INFERENCE_URL,
    model = DEFAULT_ASR_MODEL,
    semanticPunctuation = true,
    onTranscript = () => {},
    logger = null,
    WebSocketImpl = WebSocket,
  }) {
    this.apiKey = String(apiKey || '').trim()
    this.url = String(url || DEFAULT_INFERENCE_URL).trim() || DEFAULT_INFERENCE_URL
    this.model = String(model || DEFAULT_ASR_MODEL).trim() || DEFAULT_ASR_MODEL
    this.semanticPunctuation = Boolean(semanticPunctuation)
    this.onTranscript = onTranscript
    this.logger = logger
    this.WebSocketImpl = WebSocketImpl

    this.ws = null
    this.taskId = ''
    this.ready = false
    this.connecting = false
    this.closed = false
    this.pendingAudio = []
    this.pendingBytes = 0
    this.lastErrorAt = 0
  }

  pushAudio(base64Pcm, { hasSpeech = false } = {}) {
    if (this.closed || !this.apiKey || typeof base64Pcm !== 'string' || !base64Pcm) return
    const pcm = Buffer.from(base64Pcm, 'base64')
    if (!pcm.length) return
    if (this.ready && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(pcm)
      return
    }
    if (!this.connecting && !this.ws) {
      // Connect lazily on real speech (avoid opening an idle ASR socket on silence)
      if (!hasSpeech) return
      if (Date.now() - this.lastErrorAt < 2000) return
      this.#connect()
    }
    if (this.connecting) {
      this.pendingAudio.push(pcm)
      this.pendingBytes += pcm.length
      while (this.pendingBytes > MAX_PENDING_AUDIO_BYTES && this.pendingAudio.length) {
        const dropped = this.pendingAudio.shift()
        this.pendingBytes -= dropped.length
      }
    }
  }

  #connect() {
    if (this.closed || this.connecting || this.ws) return
    this.connecting = true
    this.ready = false
    const taskId = randomUUID().replaceAll('-', '')
    this.taskId = taskId
    const startedAt = Date.now()
    let ws
    try {
      ws = new this.WebSocketImpl(this.url, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
      })
    } catch (error) {
      this.connecting = false
      this.lastErrorAt = Date.now()
      this.logger?.warn('agent_memory.fast_asr.connect_failed', { error: error?.message || String(error) })
      return
    }
    this.ws = ws

    ws.on('open', () => {
      if (this.ws !== ws || this.closed) return
      ws.send(JSON.stringify({
        header: {
          action: 'run-task',
          task_id: taskId,
          streaming: 'duplex',
        },
        payload: {
          task_group: 'audio',
          task: 'asr',
          function: 'recognition',
          model: this.model,
          input: {},
          parameters: {
            format: 'pcm',
            sample_rate: 16000,
            semantic_punctuation_enabled: this.semanticPunctuation,
            heartbeat: true,
          },
        },
      }))
    })

    ws.on('message', raw => {
      if (this.ws !== ws || this.closed) return
      let msg
      try {
        msg = JSON.parse(raw.toString())
      } catch {
        return
      }
      const event = msg?.header?.event
      if (event === 'task-started') {
        this.connecting = false
        this.ready = true
        this.logger?.info('agent_memory.fast_asr.connected', {
          model: this.model,
          durationMs: Date.now() - startedAt,
        })
        for (const chunk of this.pendingAudio) {
          if (ws.readyState === WebSocket.OPEN) ws.send(chunk)
        }
        this.pendingAudio = []
        this.pendingBytes = 0
        return
      }
      if (event === 'result-generated') {
        const sentence = msg?.payload?.output?.sentence
        const text = typeof sentence?.text === 'string' ? sentence.text.trim() : ''
        if (!text) return
        this.onTranscript({
          sentenceId: sentence.sentence_id != null ? String(sentence.sentence_id) : '',
          text,
          sentenceEnd: sentence.sentence_end === true,
        })
        return
      }
      if (event === 'task-failed') {
        this.lastErrorAt = Date.now()
        this.logger?.warn('agent_memory.fast_asr.failed', {
          model: this.model,
          code: msg?.header?.error_code,
          error: msg?.header?.error_message,
        })
        this.#teardownSocket(ws)
      } else if (event === 'task-finished') {
        this.#teardownSocket(ws)
      }
    })

    ws.on('error', error => {
      if (this.ws !== ws) return
      this.lastErrorAt = Date.now()
      this.logger?.warn('agent_memory.fast_asr.error', {
        model: this.model,
        error: error?.message || String(error),
      })
      this.#teardownSocket(ws)
    })

    ws.on('close', () => {
      if (this.ws !== ws) return
      this.#teardownSocket(ws)
    })
  }

  #teardownSocket(ws) {
    if (this.ws === ws) {
      this.ws = null
      this.taskId = ''
      this.ready = false
      this.connecting = false
      this.pendingAudio = []
      this.pendingBytes = 0
    }
    try {
      if (ws && ws.readyState === WebSocket.OPEN) ws.close()
    } catch {}
  }

  reset() {
    const ws = this.ws
    const taskId = this.taskId
    if (ws && this.ready && ws.readyState === WebSocket.OPEN && taskId) {
      try {
        ws.send(JSON.stringify({
          header: {
            action: 'finish-task',
            task_id: taskId,
            streaming: 'duplex',
          },
          payload: { input: {} },
        }))
      } catch {}
    }
    this.#teardownSocket(ws)
  }

  close() {
    this.closed = true
    this.reset()
  }
}
