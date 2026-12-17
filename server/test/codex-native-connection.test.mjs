import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WebSocketServer } from 'ws'
import { CodexConnection } from '../src/backend/native-codex/connection.mjs'

async function daemon(t, handler) {
  const directory = mkdtempSync(join(tmpdir(), 'codex-rpc-'))
  const socket = join(directory, 'daemon.sock')
  const server = createServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', ws => ws.on('message', raw => {
    const message = JSON.parse(raw)
    if (message.method === 'initialize') ws.send(JSON.stringify({ id: message.id, result: {} }))
    else handler(ws, message)
  }))
  await new Promise(resolve => server.listen(socket, resolve))
  const client = new CodexConnection(socket, { timeoutMs: 100 })
  t.after(async () => {
    client.close()
    for (const ws of wss.clients) ws.terminate()
    await new Promise(resolve => wss.close(resolve))
    await new Promise(resolve => server.close(resolve))
    rmSync(directory, { recursive: true, force: true })
  })
  await client.connect()
  return client
}

test('Unix daemon transport correlates replies and forwards approval requests', async t => {
  const client = await daemon(t, (ws, message) => {
    if (message.method === 'thread/loaded/list') {
      ws.send(JSON.stringify({ id: 55, method: 'item/fileChange/requestApproval', params: { threadId: 't1' } }))
      ws.send(JSON.stringify({ id: message.id, result: { data: ['t1'] } }))
    }
  })
  const incoming = []
  client.on('message', message => incoming.push(message))
  assert.deepEqual(await client.rpc('thread/loaded/list'), { data: ['t1'] })
  assert.equal(incoming[0].id, 55)
})

test('lost reply times out without retrying the write', async t => {
  let writes = 0
  const client = await daemon(t, (_ws, message) => { if (message.method === 'thread/queue/add') writes++ })
  await assert.rejects(client.rpc('thread/queue/add'), /outcome unknown/)
  assert.equal(writes, 1)
  assert.equal(client.pending.size, 0)
})

test('socket loss rejects outstanding writes instead of leaving promises pending', async t => {
  const client = await daemon(t, (ws, message) => { if (message.method === 'thread/queue/add') ws.close() })
  await assert.rejects(client.rpc('thread/queue/add'), /disconnected; outcome unknown/)
})
