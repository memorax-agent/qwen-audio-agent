import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

// Sensitive content never passes through the general Gateway or WebUI loggers.
export class RecallLog {
  constructor(stateDirectory, logger) {
    this.directory = join(stateDirectory, 'logs')
    this.logger = logger
    this.pending = Promise.resolve()
  }

  start(ctx, phase, { query = null, turnId, callId } = {}) {
    const started = performance.now()
    const { sessionId, requestId } = ctx
    const record = { time: new Date().toISOString(), phase, sessionId, turnId, callId, requestId, query }
    // Local to this read. Never serialize the request context, headers or errors.
    ctx.recall = record
    return (status, items, modelInput, observeOutput) => {
      record.durationMs = Math.round(performance.now() - started)
      record.status = status
      record.raw ??= items ?? null
      const write = input => this.append({ ...record, modelInput: input })
      if (observeOutput) observeOutput(write)
      else write(modelInput)
    }
  }

  append(record) {
    this.pending = this.pending.then(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      await appendFile(join(this.directory, 'agent-memory-recall.jsonl'),
        JSON.stringify(record) + '\n', { mode: 0o600 })
    }).catch(() => this.logger?.warn?.('agent_memory.recall_log_failed'))
  }

  close() {
    return this.pending
  }
}
