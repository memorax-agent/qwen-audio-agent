import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createAgentMemoryProvider } from '../src/agent-memory/provider-factory.mjs'
import { MemoraxProvider } from '../src/agent-memory/providers/memorax/provider.mjs'
import { MemoryRuntime } from '../src/agent-memory/runtime.mjs'
import { memoryContext } from '../src/agent-memory/context.mjs'
import { receipt } from '../src/agent-memory/feedback.mjs'

const ctx = { userId: 'owner +中', sessionId: 'chat', requestId: 'record-1' }
const config = { baseUrl: 'https://example.invalid/v1', apiKey: 'test', apiMode: 'preview', pollMs: 1 }
const accepted = () => Response.json({ success: true, data: { status: 'accepted', task_id: 'a/b' } }, { status: 202 })
const terminal = () => Response.json({ status: 'success', memory: { operations: { ADD: 1, UPSERT_BUCKET: 1 } },
  materialization_report: [{ status: 'success', bucket_ids: ['private'] }, { status: 'success', bucket_ids: [] }] })
const searchResult = memories => Response.json({ success: true, data: { status: 'complete', memories } })

function make(t, fetchImpl, options = {}) {
  const provider = new MemoraxProvider({ ...config, fetchImpl, ...options })
  t.after(() => provider.close())
  return provider
}

function voice(t, provider) {
  const runtime = new MemoryRuntime({ provider })
  const events = []
  const turns = { turnGeneration: 0 }
  let transcript = ''
  const session = runtime.createSession({ ownerId: ctx.userId, sessionId: ctx.sessionId, turns,
    transcripts: { transcript: async () => transcript }, getFrontend: () => ({}), onStatus: event => events.push(event) })
  t.after(() => runtime.close())
  return { events, session, call(text, args) {
    const turnId = turns.committedTurnId = String(++turns.turnGeneration)
    transcript = text
    session.input({ turnId, turnGeneration: turns.turnGeneration, transcript })
    return session.handleTool(args, { turnId })
  } }
}

test('factory keeps standard mode isolated and supports a custom Preview platform', async () => {
  const options = { agentMemoryProvider: 'memorax', memoraxBaseUrl: config.baseUrl, memoraxApiKey: config.apiKey }
  const standard = createAgentMemoryProvider(options)
  assert.equal(standard.client.headers['X-Platform'], undefined)
  const preview = createAgentMemoryProvider({ ...options, memoraxApiMode: 'preview', memoraxPlatform: 'pilot' })
  assert.equal(preview.client.headers['X-Platform'], 'pilot')
  assert.throws(() => createAgentMemoryProvider({ ...options, memoraxApiMode: 'other' }), /MEMORAX_API_MODE/)
  await Promise.all([standard.close(), preview.close()])
})

test('HTTPS gateway stays local to its client and a namespace scopes every operation and receipt', async t => {
  const baseUrl = 'https://preview.gateway.example.invalid'
  const tlsServername = 'gateway.example.invalid'
  for (const invalid of ['http://preview.gateway.example.invalid', 'https://elsewhere.invalid',
    'https://deep.preview.gateway.example.invalid']) {
    assert.throws(() => new MemoraxProvider({ ...config, baseUrl: invalid, tlsServername }), /TLS_SERVERNAME/)
  }
  assert.throws(() => new MemoraxProvider({ ...config, namespace: 'foo_bar' }), /NAMESPACE/)
  const calls = []
  const owner = 'site-1_' + ctx.userId
  let returnedOwner = owner
  const provider = make(t, async (url, init) => {
    calls.push({ url, ...init })
    if (init.method === 'GET') return terminal()
    if (url.endsWith('/add')) return accepted()
    if (url.endsWith('/forget')) return Response.json({ status: 'success', deleted_count: 1 })
    return searchResult([{ type: 'summary', id: 'item', user_id: returnedOwner, content: 'test content' }])
  }, { baseUrl, tlsServername, namespace: 'site-1', waitForCompletion: true })
  assert.equal((await provider.remember(ctx, { content: 'test content' })).ok, true)
  assert.equal((await provider.search(ctx, 'query'))[0].content, 'test content')
  returnedOwner = ctx.userId
  await assert.rejects(provider.search(ctx, 'query'), /owner mismatch/)
  assert.equal((await provider.forget(ctx, 'query')).ok, true)
  assert.equal(calls.length, 5)
  const dispatcher = calls[0].dispatcher
  assert.ok(dispatcher)
  for (const call of calls) {
    assert.ok(call.url.startsWith(baseUrl + '/v1/memories/'))
    assert.equal(call.redirect, 'error')
    assert.equal(call.dispatcher, dispatcher)
    if (call.method === 'GET') assert.equal(new URL(call.url).searchParams.get('user_id'), owner)
    else assert.equal(JSON.parse(call.body).user_id, owner)
  }
  await provider.close()
  assert.equal(dispatcher.destroyed, true)
  const direct = make(t, async (_, init) => {
    assert.equal(init.dispatcher, undefined)
    assert.equal(JSON.parse(init.body).user_id, ctx.userId)
    return searchResult([])
  })
  await direct.search(ctx, 'query')
})

test('Preview returns on 202, then polls the original scoped task through processing and transient 503', async t => {
  const calls = [], logs = []
  const gate = Promise.withResolvers()
  const done = Promise.withResolvers()
  const provider = make(t, async (url, init) => {
    calls.push({ url, ...init })
    if (init.method === 'POST') return accepted()
    await gate.promise
    if (calls.length === 2) return Response.json({}, { status: 503 })
    if (calls.length === 3) return Response.json({ status: 'processing' })
    return terminal()
  }, { logger: { info: (...args) => done.resolve(args), warn: (...args) => logs.push(args) } })
  const result = await provider.remember(ctx, { content: 'private', timestamp: 1790000000000, source: 'confirmed' })
  assert.deepEqual(result, { ok: true, accepted: true, taskId: 'a/b' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, config.baseUrl + '/memories/add')
  assert.deepEqual(JSON.parse(calls[0].body), {
    user_id: ctx.userId, session_id: 'chat', record_id: 'record-1', async_mode: true,
    messages: [{ message_id: 'record-1-m1', role: 'user', timestamp: 1790000000000, content: 'private' }],
  })
  gate.resolve()
  assert.deepEqual(await done.promise, ['agent_memory.memorax_write_completed',
    { operations: { ADD: 1, UPSERT_BUCKET: 1 }, buckets: 1 }])
  assert.equal(calls.length, 4)
  for (const call of calls) {
    assert.equal(call.headers['X-Platform'], 'memory')
    assert.equal(call.headers['X-Request-ID'], ctx.requestId)
  }
  assert.ok(calls.slice(1).every(c => c.method === 'GET' && c.url === config.baseUrl
    + '/memories/add/status/a%2Fb?user_id=' + encodeURIComponent(ctx.userId)))
  assert.deepEqual(logs, [])
})

test('Preview retries the same record, message IDs and timestamps after ambiguous POST failures', async t => {
  const posts = []
  const provider = make(t, async (_, init) => {
    if (init.method === 'GET') return terminal()
    posts.push(JSON.parse(init.body))
    if (posts.length === 1) throw new DOMException('lost', 'TimeoutError')
    if (posts.length === 2) return Response.json({}, { status: 503 })
    return accepted()
  }, { waitForCompletion: true })
  const messages = [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'two', timestamp: 1790000000 }]
  for (let n = 0; n < 2; n++) {
    assert.deepEqual(await provider.ingest(ctx, messages), { ok: false, error: 'unconfirmed' })
    await delay(2)
  }
  assert.deepEqual(await provider.ingest(ctx, messages), { ok: true })
  assert.deepEqual(posts[0], posts[1])
  assert.deepEqual(posts[1], posts[2])
  assert.deepEqual(posts[0].messages.map(m => m.message_id), ['record-1-m1', 'record-1-m2'])
  assert.equal(posts[0].messages[1].timestamp, 1790000000000)
  assert.match(String(posts[0].messages[0].timestamp), /^\d{13}$/)
})

test('503 with a task reference resumes status reads on timeout without reposting', async t => {
  const methods = []
  const provider = make(t, async (_, init) => {
    methods.push(init.method)
    if (init.method === 'POST') return Response.json({ error: { details: { task_id: 'task' } } }, { status: 503 })
    return terminal()
  }, { pollTimeoutMs: 15, pollMs: 100 })
  const save = () => provider.remember(ctx, { content: 'private' })
  assert.equal((await save()).error, 'unconfirmed')
  provider.client.pollMs = 1
  provider.client.pollTimeoutMs = 1000
  assert.deepEqual(await save(), { ok: true })
  assert.deepEqual(methods, ['POST', 'GET'])
})

test('Preview reports background failures without leaking data and cancels pending polls on close', async t => {
  for (const status of ['failed', 'partial', 'timeout']) {
    const warned = Promise.withResolvers()
    const provider = make(t, async (_, init) => init.method === 'POST' ? accepted()
      : Response.json({ status: status === 'partial' ? 'success' : status, error: 'secret',
        materialization_report: [{ status: 'failed', reason: 'secret' }] }), {
      logger: { warn: (...args) => warned.resolve(args) },
      ...(status === 'timeout' ? { pollTimeoutMs: 15, pollMs: 100 } : {}),
    })
    assert.equal((await provider.remember(ctx, { content: 'private' })).accepted, true)
    assert.deepEqual(await warned.promise, ['agent_memory.memorax_write_failed', { path: 'add', status }])
  }
  const warnings = [], started = Promise.withResolvers()
  const provider = make(t, async (_, init) => {
    if (init.method === 'POST') return accepted()
    started.resolve(init.signal)
    await delay(5000, null, { signal: init.signal })
    return terminal()
  }, { logger: { warn: (...args) => warnings.push(args) } })
  await provider.remember(ctx, { content: 'private' })
  const signal = await started.promise
  await provider.close()
  assert.ok(signal.aborted)
  assert.equal(provider.polls.size, 0)
  assert.deepEqual(warnings, [])
})

test('Preview search preserves bucket evidence, current preferences survive long profiles, opening stays compact', async t => {
  const requests = []
  const memories = [
    { id: 's', type: 'summary', content: '旧会议' },
    { id: 'p', type: 'bucket', name: 'Personal profile', content: [
      '[restriction] ' + '无关资料'.repeat(400), '[history] 曾经选 A', '[preference] 现在选 B',
    ] },
    { id: 'item', type: 'bucket', name: '物品', content: [{ attribute: '位置', value: '柜子' }] },
    { id: 'scene', type: 'bucket', name: '场景', content: '会议记录' },
  ]
  const provider = make(t, async (_, init) => {
    requests.push(JSON.parse(init.body))
    return searchResult(memories)
  })
  const hits = await provider.search(ctx, '偏好', { tokenLimit: 900 })
  assert.deepEqual(requests[0], { user_id: ctx.userId, query: '偏好', top_k: 5, token_limit: 900 })
  assert.equal(hits[0].content, '旧会议')
  assert.match(hits[2].content, /物品.*位置：柜子/su)
  assert.match(hits[3].content, /场景.*会议记录/su)
  assert.match(memoryContext(hits), /Personal profile.*\[preference\] 现在选 B.*\[history\] 曾经选 A/su)
  const opening = await provider.loadContext(ctx)
  assert.deepEqual(opening.map(x => x.content), ['【Personal profile】\n[preference] 现在选 B'])
  assert.equal(requests[1].top_k, 4)
  memories[0].user_id = 'other'
  await assert.rejects(provider.search(ctx, 'q'), /owner mismatch/)
})

test('rendered fallback and unrelated candidates cannot assert a match in the tool, Live receipt or card', async t => {
  const provider = make(t, async () => Response.json({ success: true,
    data: { status: 'complete', rendered_memories: '雨伞在柜子' } }))
  const { call, events } = voice(t, provider)
  const query = () => call('护照呢', { action: 'search', query: '护照' })
  const reply = await query()
  assert.equal(reply.status, 'candidates')
  assert.match(reply.message, /没有记录/)
  assert.match(receipt(reply), /候选.*没有记录.*雨伞/su)
  assert.equal(events.at(-1).status, 'candidates')
  assert.equal(events.at(-1).detail, undefined)
  provider.client.fetch = async () => searchResult([])
  assert.equal((await query()).status, 'not_found')
  provider.client.fetch = async () => Response.json({ status: 'partial', memories: [] })
  assert.equal((await query()).status, 'unavailable')
})

test('voice distinguishes acceptance from completion and closes a 405 forget draft without retry', async t => {
  const posts = []
  const provider = make(t, async (url, init) => {
    posts.push([url, JSON.parse(init.body)])
    return url.endsWith('/add') ? accepted() : Response.json({}, { status: 405 })
  }, { pollMs: 60000 })
  const { call, session, events } = voice(t, provider)
  await call('记住这条', { action: 'remember', content: '出差靠窗' })
  const confirm = () => call('确认', { action: 'confirm' })
  const saved = await confirm()
  assert.equal(saved.status, 'accepted')
  assert.match(receipt(saved), /已受理/)
  assert.equal(session.pending, null)
  assert.equal(events.at(-1).status, 'accepted')
  assert.ok(!events.some(e => e.status === 'completed' || e.ok))
  await call('忘掉偏好', { action: 'forget', query: '偏好' })
  const result = await confirm()
  assert.equal(result.status, 'unsupported')
  assert.match(receipt(result), /当前记忆环境暂不支持删除记忆/)
  assert.equal(session.pending, null)
  assert.equal(events.at(-1).status, 'unsupported')
  assert.equal((await call('重试', { action: 'confirm' })).status, 'clarify')
  assert.equal(posts.length, 2)
  assert.deepEqual(posts[1], [config.baseUrl + '/memories/forget', { user_id: ctx.userId, query: '偏好' }])
})

test('Preview background write settlement updates status card to completed and fires onSettled callback', async t => {
  const gate = Promise.withResolvers()
  const settledDone = Promise.withResolvers()
  const provider = make(t, async (_url, init) => {
    if (init.method === 'POST') return accepted()
    await gate.promise
    return terminal()
  })
  const runtime = new MemoryRuntime({ provider })
  const events = []
  const settled = []
  const turns = { turnGeneration: 1 }
  const session = runtime.createSession({
    ownerId: ctx.userId,
    sessionId: ctx.sessionId,
    turns,
    transcripts: { transcript: async () => '' },
    getFrontend: () => ({}),
    onStatus: event => events.push(event),
    onSettled: event => {
      settled.push(event)
      settledDone.resolve(event)
    },
  })
  t.after(() => runtime.close())
  await session.handleTool({ action: 'remember', content: '出差靠窗' }, { turnId: 't1', callId: 'c1' })
  const saved = await session.handleTool({ action: 'confirm' }, { turnId: 't1', callId: 'c2' })
  assert.equal(saved.status, 'accepted')
  assert.equal(events.at(-1).id, 'c2')
  assert.equal(events.at(-1).status, 'accepted')
  assert.equal(settled.length, 0)

  gate.resolve()
  const doneEvent = await settledDone.promise
  assert.equal(doneEvent.id, 'c2')
  assert.equal(doneEvent.ok, true)
  assert.equal(doneEvent.status, 'completed')
  assert.deepEqual(doneEvent.params, { content: '出差靠窗' })
  const finalCard = events.at(-1)
  assert.equal(finalCard.id, 'c2')
  assert.equal(finalCard.status, 'completed')
  assert.equal(finalCard.ok, true)
  assert.match(finalCard.result, /已完成，记忆已保存/u)
})
