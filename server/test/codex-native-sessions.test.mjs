import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NativeCodexSessions } from '../src/backend/native-codex/native-sessions.mjs'

const owner = { ownerId: 'owner' }
function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'native-codex-'))
  const client = new EventEmitter()
  const calls = []
  const queue = []
  client.connect = async () => client
  client.close = () => client.emit('disconnected')
  client.respond = (id, result) => calls.push({ method: 'respond', id, result })
  client.rpc = async (method, params) => {
    calls.push({ method, params })
    if (method === 'thread/loaded/list') return { data: ['thread-1'] }
    if (method === 'thread/read') return { thread: { id: params.threadId, status: { type: 'idle' } } }
    if (method === 'thread/queue/add') { queue.push({ id: 'queue-1' }); return { queuedSubmission: queue.at(-1) } }
    if (method === 'thread/queue/list') return { data: queue }
    if (method === 'thread/turns/list') return { data: [{ id: 'turn-1', status: 'inProgress' }] }
    if (method === 'thread/items/list') return { data: [{ item: { id: 'item-1', text: 'hello' } }], nextCursor: 'older' }
    return {}
  }
  const options = { socketPath: '/test.sock', ownerId: 'owner', stateDirectory: directory, connectionFactory: () => client }
  const service = new NativeCodexSessions(options)
  t.after(() => { service.close(); rmSync(directory, { recursive: true, force: true }) })
  return { service, client, calls, queue, options }
}

test('both Codex socket settings require local absolute paths', () => {
  for (const bad of [{ socketPath: 'relative.sock' }, { paneSocket: 'https://example.com' }]) {
    assert.throws(() => new NativeCodexSessions({
      socketPath: '/test.sock', stateDirectory: tmpdir(), ...bad,
    }), /absolute local Unix socket paths/)
  }
})

test('discovery is owner-scoped and attaching never overrides native configuration', async t => {
  const { service, calls } = setup(t)
  await assert.rejects(service.list({ ownerId: 'other' }), { status: 403 })
  assert.equal(calls.length, 0)
  assert.equal((await service.list(owner)).sessions.length, 1)
  await assert.rejects(service.execute('missing', 'attach', {}, owner), { status: 404 })
  await service.execute('thread-1', 'attach', {}, owner)
  assert.deepEqual(calls.find(call => call.method === 'thread/resume').params, { threadId: 'thread-1', excludeTurns: true })
  await service.execute('thread-1', 'detach', {}, owner)
  assert.equal(calls.some(call => call.method === 'turn/interrupt'), false)
})

test('send is durable and idempotent; timeout is never replayed after restart', async t => {
  const { service, client, calls, options } = setup(t)
  await service.execute('thread-1', 'attach', {}, owner)
  const original = client.rpc
  client.rpc = async (method, params) => {
    if (method === 'thread/queue/add') { calls.push({ method, params }); throw new Error('timeout; outcome unknown') }
    return original(method, params)
  }
  const body = { requestId: 'request-1', text: 'do work' }
  assert.equal((await service.execute('thread-1', 'send', body, owner)).status, 'unconfirmed')
  service.close()
  const restored = new NativeCodexSessions(options)
  t.after(() => restored.close())
  await restored.execute('thread-1', 'attach', {}, owner)
  assert.equal((await restored.execute('thread-1', 'send', body, owner)).status, 'unconfirmed')
  assert.equal(calls.filter(call => call.method === 'thread/queue/add').length, 1)
  await assert.rejects(restored.execute('thread-1', 'send', { ...body, text: 'changed' }, owner), { status: 409 })
})

test('FIFO preserves terminal submissions; cancel deletes only owned queue entries', async t => {
  const { service, calls, queue } = setup(t)
  queue.push({ id: 'terminal-entry' })
  await service.execute('thread-1', 'attach', {}, owner)
  assert.equal((await service.execute('thread-1', 'send', { requestId: 'r1', text: 'hello' }, owner)).status, 'queued')
  assert.equal(calls.some(call => call.method === 'thread/queue/start'), false)
  await service.execute('thread-1', 'cancel', {}, owner)
  assert.deepEqual(calls.filter(call => call.method === 'thread/queue/delete').map(call => call.params.queuedSubmissionId), ['queue-1'])
  assert.equal(calls.filter(call => call.method === 'turn/interrupt').length, 1)
})

test('approval requires explicit decision, is thread-scoped, and expires on resolution', async t => {
  const { service, client, calls } = setup(t)
  await service.execute('thread-1', 'attach', {}, owner)
  client.emit('message', { id: 7, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread-1' } })
  assert.equal((await service.history('thread-1', null, owner)).permissions.length, 1)
  await assert.rejects(service.execute('thread-1', 'permission', { requestId: '7' }, owner), { status: 400 })
  await service.execute('thread-1', 'permission', { requestId: '7', decision: 'decline' }, owner)
  assert.deepEqual(calls.find(call => call.method === 'respond').result, { decision: 'decline' })
  await assert.rejects(service.execute('thread-1', 'permission', { requestId: '7', decision: 'accept' }, owner), { status: 409 })
  client.emit('message', { id: 8, method: 'item/fileChange/requestApproval', params: { threadId: 'thread-1' } })
  client.emit('message', { method: 'serverRequest/resolved', params: { requestId: 8 } })
  assert.equal((await service.history('thread-1', null, owner)).permissions.length, 0)
})

test('disconnection clears subscriptions and requires explicit reattach', async t => {
  const { service, client } = setup(t)
  await service.execute('thread-1', 'attach', {}, owner)
  client.emit('disconnected')
  await assert.rejects(service.execute('thread-1', 'send', { requestId: 'r1', text: 'hello' }, owner), { status: 409 })
})

test('Gateway protocol dispatch preserves authenticated owner and correlates the result', async t => {
  const { GatewayClientCommandRuntime } = await import('../src/client/client-command-runtime.mjs')
  const { parseGatewayClientProtocolMessage, parseGatewayServerProtocolMessage } = await import('../../shared/protocol/gateway-client-protocol.mjs')
  const { service } = setup(t)
  const runtime = new GatewayClientCommandRuntime({ nativeCodexSessions: service, taskManager: {}, taskOperations: {}, conversationHistory: {} })
  const message = parseGatewayClientProtocolMessage({ type: 'codex.session.request', event_id: 'event-1', action: 'list' })
  await assert.rejects(runtime.execute(message, { ownerId: 'other' }), { status: 403 })
  const result = await runtime.execute(message, owner)
  assert.equal(result.request_event_id, 'event-1')
  assert.equal(parseGatewayServerProtocolMessage({ ...result, event_id: 'reply-1' }).result.sessions.length, 1)
})

test('tmux display requires a unique current title and cwd, never just the directory', async () => {
  const { associatePanes } = await import('../src/backend/native-codex/tmux.mjs')
  const sessions = ['a', 'b', 'c'].map(id => ({ id, cwd: '/same', name: id === 'a' ? 'active' : 'duplicate' }))
  const panes = [
    { session: 'talk3', address: 'talk3:0.0', cwd: '/same', title: '⠏ active | same' },
    { session: 'talk', address: 'talk:0.0', cwd: '/same', title: 'duplicate | same' },
    { session: 'talk2', address: 'talk2:0.0', cwd: '/other', title: 'active | other' },
  ]
  const labeled = associatePanes(sessions, panes)
  assert.deepEqual(labeled.map(s => s.panes.map(p => p.session)), [['talk3'], [], []])
  assert.deepEqual(labeled.map(s => s.id), ['a', 'b', 'c'])
})

test('consumed native submissions leave the pending list and are never started twice', async t => {
  const { service, client, calls, queue } = setup(t)
  await service.execute('thread-1', 'attach', {}, owner)
  const rpc = client.rpc
  client.rpc = async (method, params) => {
    const result = await rpc(method, params)
    if (method === 'thread/queue/add') queue.shift()
    return result
  }
  const receipt = await service.execute('thread-1', 'send', { requestId: 'hello', text: '你好' }, owner)
  assert.equal(receipt.status, 'dequeued')
  assert.equal(service.pending('thread-1').length, 0)
  assert.equal(calls.filter(call => call.method === 'thread/queue/start').length, 0)
})

test('unchanged history sends a digest and new answers invalidate it', async t => {
  const { service, client } = setup(t)
  await service.execute('thread-1', 'attach', {}, owner)
  const rpc = client.rpc
  const data = [{ item: { type: 'reasoning', content: 'private' } },
    { item: { type: 'userMessage', id: 'u', content: [{ type: 'text', text: '你好' }] } }]
  client.rpc = (method, params) => method === 'thread/items/list' ? { data } : rpc(method, params)
  const first = await service.history('thread-1', null, owner)
  assert.equal(first.items.length, 1)
  assert.equal(JSON.stringify(first).includes('private'), false)
  assert.deepEqual(await service.history('thread-1', null, owner, first.revision), { unchanged: true, revision: first.revision })
  data.unshift({ item: { type: 'agentMessage', text: 'hello', id: 'agent' } })
  const second = await service.history('thread-1', null, owner, first.revision)
  assert.equal(second.items[0].item.text, 'hello')
  assert.notEqual(second.revision, first.revision)
})
