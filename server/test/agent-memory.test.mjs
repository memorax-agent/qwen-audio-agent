import assert from 'node:assert/strict'
import test from 'node:test'
import { MemoryRuntime } from '../src/agent-memory/runtime.mjs'
import { createAgentMemoryProvider } from '../src/agent-memory/provider-factory.mjs'
import { MemoryIngest } from '../src/agent-memory/ingest.mjs'
import { MemoraxProvider } from '../src/agent-memory/providers/memorax/provider.mjs'
import { ConversationSync } from '../src/conversation/conversation-sync.mjs'
import { TurnTranscripts } from '../src/frontend/tools/turn-transcripts.mjs'
import { RealtimeTurnState } from '../src/voice/realtime-turn-state.mjs'
import { TaskOperations } from '../src/orchestration/task-operations.mjs'
import { TaskManager } from '../src/task/task-manager.mjs'
import { createGatewayApplication } from '../src/app/gateway-application.mjs'
import { config } from '../src/core/config.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mock = (agentMemoryMockDelayMs = 0) => createAgentMemoryProvider({ agentMemoryProvider: 'mock', agentMemoryMockDelayMs })
const ctx = { userId: 'owner', sessionId: 'A', requestId: 'req' }

function open(runtime, sessionId = 'A', frontend = {}, ownerId = ctx.userId) {
  const turns = new RealtimeTurnState()
  const transcripts = new TurnTranscripts()
  const session = runtime.createSession({ ownerId, sessionId, turns, transcripts, getFrontend: () => frontend })
  let n = 0
  const input = (transcript, op) => {
    const turn = turns.beginManual('turn' + ++n).context
    transcripts.record(turn.turnId, transcript)
    session.input({ ...turn, transcript })
    return op ? session.handleOperation(op, turn) : turn
  }
  return { session, input, turns, transcripts }
}

test('per-Gateway off/mock/memorax selection keeps the upstream default and excludes digest', async t => {
  for (const mode of [undefined, 'off', 'mock', 'memorax']) {
    const dir = mkdtempSync(join(tmpdir(), 'agent-memory-'))
    const app = createGatewayApplication({
      config: { ...config, agentMemoryProvider: mode, agentMemoryAutoIngest: false,
        stateDirectory: dir, taskStatePath: join(dir, 'tasks.json'), sessionDigestPath: join(dir, 'digest.json'),
        frontendMemoryPath: join(dir, 'memory'), sessionDigestEnabled: true, memoryAutoEnabled: false,
        memoryProvider: 'markdown', preferenceLearningEnabled: false, reminderSchedulerEnabled: false,
        memoraxBaseUrl: 'https://example.invalid', memoraxApiKey: 'fake' },
      autoStart: false, frontendMcp: null, frontendOpenApi: null, publicEndpoint: null,
      conversationSync: new ConversationSync(), logger: { info() {}, warn() {}, error() {}, debug() {} },
    })
    t.after(async () => {
      await app.close()
      rmSync(dir, { recursive: true, force: true })
    })
    const native = !mode || mode === 'off'
    assert.equal(Boolean(app.services.sessionDigests), native)
    assert.equal('frontendMemory' in app.services, native)
    assert.equal(Boolean(app.services.agentMemory), !native)
    if (!native) assert.equal(app.services.agentMemory.ingest, null)
  }
})

test('draft correction, confirmation, cross-session search, scoped updates and stale recalls', async () => {
  const provider = mock(10)
  const runtime = new MemoryRuntime({ provider })
  const a = open(runtime)
  const draft = content => ({ action: 'remember', content })
  const confirm = { action: 'confirm' }
  await a.input('记住门卡在玄关', draft('门卡在玄关'))
  assert.notEqual((await a.input('嗯嗯', confirm)).status, 'completed')
  await a.input('改成书房蓝盒子', draft('门卡在书房蓝盒子'))
  const result = a.input('确认保存', confirm)
  await Promise.resolve()
  a.session.close()
  assert.equal((await result).status, 'completed')
  const b = open(runtime, 'B')
  await b.session.initialize()
  assert.deepEqual(b.session.snapshot, [])
  const search = { action: 'search', query: '门卡' }
  const read = await b.input('门卡呢', search)
  assert.deepEqual(read.items.map(i => i.content), ['门卡在书房蓝盒子'])
  assert.equal(read.items[0].source, 'user-confirmed')
  assert.ok(read.items[0].time)
  const other = { ...ctx, userId: 'other' }
  assert.deepEqual(await provider.search(other, '门卡'), [])
  assert.equal((await provider.forget(other, '门卡')).error, 'not_found')
  await b.input('改位置', draft('门卡在背包'))
  assert.equal((await b.input('确认修改', confirm)).status, 'completed')
  assert.equal(b.session.snapshot, null)
  assert.deepEqual((await provider.search(ctx, '门卡')).map(m => m.content), ['门卡在背包'])
  const pending = b.input('门卡呢', search)
  await b.input('忘掉门卡', { action: 'forget', query: '门卡' })
  assert.equal((await pending).status, 'cancelled')
  assert.equal((await b.input('确认删除', confirm)).status, 'completed')
  assert.deepEqual(await provider.search(ctx, '门卡'), [])
  assert.equal((await b.input('门卡呢', search)).status, 'not_found')
  await runtime.close()
})

test('Mock deduplicates, replaces preferences and forgets all scoped records across the search limit', async () => {
  const provider = mock()
  const save = (content, requestId = content) => provider.remember({ ...ctx, requestId }, { content })
  const first = await save('出差优先东航')
  assert.deepEqual(await save('出差优先东航', 'again'), first)
  assert.deepEqual(await save('出差优先国航'), first)
  await save('出差优先靠窗')
  assert.deepEqual((await provider.loadContext(ctx)).map(m => m.content), ['出差优先国航', '出差优先靠窗'])
  for (let i = 0; i < 7; i++) await save('第' + i + '张门卡在抽屉')
  await save('钥匙在抽屉')
  await save('门卡是蓝色的')
  const other = { ...ctx, userId: 'other' }
  await provider.remember(other, { content: '门卡在抽屉' })
  const remove = { ...ctx, requestId: 'forget' }
  const result = await provider.forget(remove, '门卡的位置')
  assert.deepEqual(result, { ok: true, deletedCount: 7 })
  assert.deepEqual(await provider.forget(remove, '门卡的位置'), result)
  assert.deepEqual((await provider.search(ctx, '门卡')).map(m => m.content), ['门卡是蓝色的'])
  assert.equal((await provider.search(ctx, '钥匙')).length, 1)
  assert.equal((await provider.search(other, '门卡')).length, 1)
})

test('a minimal provider needs no ingest or ID operations and forget never looks up candidates', async t => {
  const calls = []
  const provider = {
    loadContext: async () => [], search: async () => assert.fail('unexpected search'),
    remember: async () => ({ ok: true }),
    forget: async (context, query) => {
      calls.push([context.userId, query])
      return { ok: true, deletedCount: 2 }
    },
  }
  assert.throws(() => new MemoryRuntime({ provider, autoIngest: true }), /ingest/)
  assert.throws(() => new MemoryRuntime({ provider: { ...provider, forget: null } }), /forget/)
  const runtime = new MemoryRuntime({ provider })
  t.after(() => runtime.close())
  const { input } = open(runtime)
  const remove = { action: 'forget', query: '门卡位置' }
  assert.equal((await input('忘掉门卡位置', remove)).query, remove.query)
  input('天气怎么样')
  assert.equal((await input('确认删除', { action: 'confirm' })).status, 'clarify')
  await input('忘掉门卡位置', remove)
  assert.equal((await input('恩恩', { action: 'confirm' })).status, 'confirm_required')
  assert.deepEqual(calls, [])
  assert.equal((await input('确认删除', { action: 'confirm' })).status, 'completed')
  assert.deepEqual(calls, [['owner', '门卡位置']])
})

test('task recall keeps objective, queues updates during lookup, never enriches updates or scheduled work', async () => {
  const provider = mock()
  const lookup = Promise.withResolvers(), release = Promise.withResolvers(), started = Promise.withResolvers()
  const search = provider.search.bind(provider)
  provider.search = async (...args) => {
    lookup.resolve()
    await release.promise
    return search(...args)
  }
  await provider.remember(ctx, { content: '出差优先东航、靠窗、上午' })
  const runtime = new MemoryRuntime({ provider })
  const tasks = new TaskManager()
  const calls = [], updates = [], finish = Promise.withResolvers()
  const ops = new TaskOperations({
    taskManager: tasks, prepareWorkContext: runtime.prepareWorkContext.bind(runtime),
    backendRuntime: {
      canUpdate: () => true,
      run(input) { calls.push(input); started.resolve(); return finish.promise },
      update(id, input) { updates.push(input); return { completion: Promise.resolve() } },
    },
  })
  const owner = { ownerId: 'owner', sessionId: 'B' }
  const objective = '安排去上海的行程'
  const task = ops.submit({ objective }, owner)
  await lookup.promise
  ops.update({ taskId: task.id, instruction: '这次坐高铁' }, owner)
  release.resolve()
  await started.promise
  assert.equal(calls[0].objective, objective)
  assert.match(calls[0].instruction, /东航.*靠窗[\s\S]*上海[\s\S]*高铁/)
  ops.update({ taskId: task.id, instruction: '改下午' }, owner)
  assert.deepEqual(updates.map(u => u.instruction), ['改下午'])
  finish.resolve({ content: 'done' })
  await tasks.wait(task.id)
  await ops.runScheduled(objective, owner)
  assert.deepEqual(calls[1], { objective })
  const next = ops.submit({ objective }, { ...owner, sessionId: 'C' })
  await tasks.wait(next.id)
  assert.match(calls[2].instruction, /东航/)
  assert.doesNotMatch(calls[2].instruction, /高铁/)
  const control = ops.submit({ objective }, { ...owner, ownerId: 'other' })
  await tasks.wait(control.id)
  assert.equal(calls[3].instruction, undefined)
})

test('optional ingest preserves a failed batch and excludes skipped turns and restored history', async () => {
  const conversationSync = new ConversationSync()
  const identity = { ownerId: 'owner', sessionId: 'D' }
  const sent = []
  const ingest = new MemoryIngest({ conversationSync, provider: {
    async ingest(context, payload) {
      sent.push({ context, payload })
      return { ok: sent.length > 1 }
    },
  } })
  const record = (turnId, content, role = 'user') => conversationSync.record({
    ...identity, id: content, turnId, content, role, source: role === 'user' ? 'voice-user' : 'realtime-direct',
  })
  record('1', 'first')
  record('1', 'answer', 'assistant')
  conversationSync.record({ ...identity, role: 'assistant', source: 'agent-result', id: 'tool',
    taskId: 'work', turnId: '1', content: 'internal result' })
  const flushing = ingest.flush(identity)
  record('2', 'forget')
  ingest.skip(identity, '2')
  record('3', 'last')
  await ingest.flush(identity)
  await flushing
  await ingest.flush(identity)
  assert.equal(sent[0].context.requestId, sent[1].context.requestId)
  assert.deepEqual(sent.map(s => s.payload.map(m => m.content)), [['first', 'answer'], ['first', 'answer'], ['last']])
})

test('Memorax HTTP contract handles nested search, owner binding, accepted polling, partial and failure', async () => {
  const calls = [], replies = [
    { success: true, data: { status: 'completed', data: [{ user_id: 'owner', fact_id: 'f', summary_id: 's',
      object_type: 'fact', memory: '门卡在书房', metadata: { source: 'oral', timestamp: 123 } }] } },
    { success: true, data: { task_id: 't', status: 'accepted' } },
    null, { status: 'processing' }, { status: 'success', memory: { results: [{ fact_ids: ['f'] }] } },
    { success: true, data: { status: 'partial' } },
    { success: true, data: { status: 'completed', deleted_count: 2 } },
    { success: true, data: { status: 'completed', deleted_count: 0 } },
    { success: true, data: { status: 'completed', data: [{ user_id: 'other', memory: 'private' }] } },
  ]
  const provider = new MemoraxProvider({
    baseUrl: 'https://example.invalid/v1', apiKey: 'fake', pollMs: 1,
    fetchImpl: async (url, init) => {
      calls.push({ url, ...init, body: init.body && JSON.parse(init.body) })
      if (!replies.length) throw new Error('offline')
      const reply = replies.shift()
      return reply ? Response.json(reply) : Response.json({}, { status: 503 })
    },
  })
  const [item] = await provider.search(ctx, '门卡', { limit: 1 })
  assert.equal(item.timestamp, 123)
  assert.equal(calls[0].body.top_k, 1)
  assert.deepEqual(await provider.remember(ctx, { content: '门卡在书房' }), { ok: true, memoryIds: ['f'] })
  assert.equal(item.id, 'f')
  assert.equal(calls[1].body.mode, 'pre_summarized')
  assert.equal(calls[1].body.add_only, false)
  assert.equal(calls[1].body.user_id, ctx.userId)
  assert.match(calls[2].url, /memories\/status\/t$/)
  assert.equal((await provider.forget(ctx, '门卡位置')).ok, false)
  assert.deepEqual(await provider.forget(ctx, '门卡位置'), { ok: true, deletedCount: 2 })
  assert.deepEqual(await provider.forget(ctx, '门卡位置'), { ok: false, deletedCount: 0, error: 'not_found' })
  assert.equal(calls[2].url, calls[3].url)
  assert.equal(calls.filter(c => c.url.endsWith('/add')).length, 1)
  assert.equal(calls[6].url, 'https://example.invalid/v1/memories/forget')
  assert.equal(calls[6].method, 'POST')
  assert.deepEqual(calls[6].body, { user_id: 'owner', query: '门卡位置' })
  assert.ok(calls.every(c => c.headers['X-Request-ID'] === ctx.requestId))
  await assert.rejects(provider.search(ctx, '门卡'), /owner mismatch/)
  await assert.rejects(provider.search(ctx, '门卡'), /offline/)
})

test('both mutations invalidate same-owner snapshots and late foreground and task reads', async t => {
  for (const action of ['remember', 'forget']) {
    const provider = mock()
    const runtime = new MemoryRuntime({ provider })
    t.after(() => runtime.close())
    const reader = open(runtime)
    const writer = open(runtime, 'B')
    const other = open(runtime, 'C', {}, 'other').session
    await provider.remember(ctx, { content: '出差优先东航' })
    await provider.remember({ ...ctx, requestId: '2' }, { content: '门卡放在玄关' })
    await Promise.all([reader.session.initialize(), writer.session.initialize(), other.initialize()])
    const old = reader.session.snapshot
    assert.equal(old.length, 1)
    const owner = { ownerId: ctx.userId, sessionId: ctx.sessionId }
    const work = { objective: '安排出差' }
    assert.doesNotMatch(await runtime.prepareWorkContext(work, owner), /门卡/)
    const late = Promise.withResolvers()
    provider.search = () => late.promise
    const recalled = runtime.prepareWorkContext(work, owner)
    const foreground = reader.input('出差呢', { action: 'search', query: '出差' })
    const draft = action === 'forget' ? { action, query: '出差偏好' } : { action, content: '出差优先国航' }
    await writer.input('调整出差偏好', draft)
    assert.equal((await writer.input('确认', { action: 'confirm' })).status, 'completed')
    late.resolve(old)
    assert.equal(await recalled, '')
    assert.equal((await foreground).status, 'cancelled')
    assert.equal(reader.session.snapshot, null)
    assert.equal(writer.session.snapshot, null)
    assert.deepEqual(other.snapshot, [])
    await reader.session.initialize()
    assert.deepEqual(reader.session.snapshot.map(m => m.content), action === 'forget' ? [] : ['出差优先国航'])
  }
})

test('Live memory lookup with both delegation formats and all four mock delays', async () => {
  await Promise.all([0, 100, 300, 800].map(async ms => {
    const provider = mock(ms)
    const runtime = new MemoryRuntime({ provider })
    await provider.remember(ctx, { content: '门卡在书房蓝盒子' })
    await Promise.all(['dashscope-live', 'openai-live'].map(async key => {
      const { session, input } = open(runtime, 'B', { provider: { key } })
      const turn = input('门卡呢？')
      const objective = key === 'openai-live' ? '门卡呢？' : 'MEMORY {"action":"search","query":"门卡"}'
      const update = await session.intercept({ input: { objective } }, turn)
      assert.equal(update.current(), true)
      assert.match(update.content, /门卡在书房蓝盒子/u)
      assert.equal(session.intercept({ input: { objective: '这次坐高铁' } }, turn), null)
      session.interrupt()
      assert.equal(update.current(), true)
      session.disconnect()
      assert.equal(update.current(), false)
    }))
    await runtime.close()
  }))
})

test('Memorax never retries an ownership rejection without user_id', async () => {
  const sent = []
  const provider = new MemoraxProvider({
    baseUrl: 'https://example.invalid', apiKey: 'fake',
    fetchImpl: async (_, { body }) => {
      sent.push(JSON.parse(body))
      return Response.json({ detail: 'extra_forbidden' }, { status: 422 })
    },
  })
  assert.equal((await provider.forget(ctx, '门卡')).ok, false)
  assert.equal((await provider.forget({ ...ctx, userId: '' }, '门卡')).ok, false)
  assert.deepEqual(sent, [{ user_id: ctx.userId, query: '门卡' }])
})

test('natural confirmation is shared by the tool and Live transcript path and stays action-specific', async () => {
  const runtime = new MemoryRuntime({ provider: mock() })
  const { input, session } = open(runtime, 'B', { provider: { key: 'openai-live' } })
  const confirm = { action: 'confirm' }
  const draft = { action: 'remember', content: '门卡在书房' }
  const live = async objective => {
    const turn = input(objective)
    const update = await session.intercept({ input: { objective } }, turn)
    return update.content
  }
  for (const phrase of ['对', '好的。', '是的', '对的，记住吧', '嗯，确认保存', '好，帮我记']) {
    await input('记住门卡在书房', draft)
    assert.match(await live(phrase), /已保存/u, phrase)
  }
  for (const phrase of ['嗯', '嗯嗯', '恩恩', '恩，恩。', '哦']) {
    await input('记住门卡在书房', draft)
    assert.equal((await input(phrase, confirm)).status, 'confirm_required')
    assert.equal((await input('是的', confirm)).status, 'completed')
  }
  for (const phrase of ['好，删掉吧', '好的，先别保存', '对吗？', '是的，改成玄关', '对不起', '重试']) {
    await input('记住门卡在书房', draft)
    assert.notEqual((await input(phrase, confirm)).status, 'completed', phrase)
    assert.equal(session.pending, null)
  }
  for (const phrase of ['好，删掉吧', '行，删掉吧']) {
    await input('记住门卡在书房', draft)
    await input('确认保存', confirm)
    assert.match(await live('忘掉门卡位置'), /请确认.*门卡位置/u)
    assert.match(await live(phrase), /已删除/u)
  }
  assert.match(await live('把门卡位置改成玄关'), /请确认.*门卡在玄关/u)
  assert.match(await live('没错，帮我修改吧'), /已保存/u)
  await runtime.close()
})

test('opening and task context preserve provider-selected results without preference keywords', async () => {
  const provider = mock()
  const items = ['我对花生过敏', '出差住万豪，坐靠窗', '我是程序员，直接给代码']
    .map((content, i) => ({ content, id: String(i) }))
  provider.loadContext = async () => items
  provider.search = async () => items
  const runtime = new MemoryRuntime({ provider })
  const { session } = open(runtime)
  await session.initialize()
  assert.deepEqual(session.snapshot, items)
  const context = await runtime.prepareWorkContext({ objective: '安排行程' }, session)
  for (const item of items) assert.ok(context.includes(item.content))
  await runtime.close()
})

test('lost receipt retries retain request identity, timestamp and semantic scope for both operations', async () => {
  for (const action of ['remember', 'forget']) {
    const provider = mock()
    const runtime = new MemoryRuntime({ provider })
    const { session, input } = open(runtime)
    const args = action === 'remember' ? {} : { query: '门卡' }
    if (action !== 'forget') args.content = '门卡在书房'
    if (action !== 'remember') await provider.remember(ctx, { content: '门卡在玄关' })
    const write = provider[action].bind(provider)
    const attempts = []
    provider[action] = async (...params) => {
      attempts.push(structuredClone(params))
      const receipt = await write(...params)
      if (attempts.length === 1) return { ok: false, error: 'unconfirmed' }
      if (attempts.length === 2) throw new Error('lost receipt')
      return receipt
    }
    const confirm = { action: 'confirm' }
    await input('操作门卡记录', { action, ...args })
    const turn = input('对')
    assert.equal((await session.handleOperation(confirm, turn)).status, 'unconfirmed')
    assert.equal((await session.handleOperation(confirm, turn)).status, 'unconfirmed')
    assert.equal(attempts.length, 1)
    assert.equal((await input('再确认一次', confirm)).status, 'unconfirmed')
    assert.equal((await input('重试', confirm)).status, 'completed')
    assert.equal(session.pending, null)
    assert.equal(attempts.length, 3)
    assert.ok(attempts[0][0].requestId)
    assert.deepEqual(attempts[0], attempts[1])
    assert.deepEqual(attempts[1], attempts[2])
    assert.deepEqual((await provider.search(ctx, '门卡')).map(m => m.content),
      action === 'forget' ? [] : ['门卡在书房'])
    await runtime.close()
  }
})

test('concurrent confirmations share one write and a late receipt cannot erase a replacement draft', async () => {
  const provider = mock()
  const runtime = new MemoryRuntime({ provider })
  const { input, session } = open(runtime)
  const receipt = Promise.withResolvers()
  const ids = []
  provider.remember = context => { ids.push(context.requestId); return receipt.promise }
  const confirm = { action: 'confirm' }
  await input('保存第一个', { action: 'remember', content: '第一个' })
  const first = input('好的', confirm)
  await Promise.resolve()
  const second = input('是的', confirm)
  await Promise.resolve()
  assert.equal(ids.length, 1)
  await input('再保存第二个', { action: 'remember', content: '第二个' })
  receipt.resolve({ ok: true })
  await Promise.all([first, second])
  assert.equal(session.pending.content, '第二个')
  assert.equal((await input('对', confirm)).status, 'completed')
  assert.equal(new Set(ids).size, 2)
  await runtime.close()
})

test('Memorax logs only sanitized endpoint and status for HTTP, service and network failures', async () => {
  const warnings = []
  const provider = createAgentMemoryProvider({
    agentMemoryProvider: 'memorax', memoraxBaseUrl: 'https://example.invalid', memoraxApiKey: 'secret',
  }, { warn: (...args) => warnings.push(args) })
  const failed = [
    () => Response.json({ detail: 'secret' }, { status: 401 }),
    () => Response.json({ error: { message: 'secret' } }, { status: 422 }),
    () => new Response('secret', { status: 500 }),
    () => Response.json({ status: 'partial', errors: ['secret'] }),
    () => { throw new TypeError('secret') },
  ]
  provider.client.fetch = async () => failed.shift()()
  const memory = { content: 'secret' }
  for (const result of [
    await provider.remember(ctx, memory),
    await provider.forget(ctx, 'secret'),
    await provider.forget(ctx, 'secret'),
    await provider.remember(ctx, memory),
    await provider.remember(ctx, memory),
  ]) assert.equal(result.ok, false)
  assert.deepEqual(warnings, [
    ['add', 401], ['forget', 422], ['forget', 500], ['add', 'partial'], ['add', 'network_error'],
  ].map(([path, status]) => ['agent_memory.memorax_write_failed', { path, status }]))
})

test('Memorax search logs only safe statuses and propagates failures and interruptions', async () => {
  const warnings = []
  const provider = new MemoraxProvider({
    baseUrl: 'https://example.invalid', apiKey: 'secret',
    logger: { warn: (...args) => warnings.push(args) },
  })
  for (const status of [401, 422, 500]) {
    provider.client.fetch = async () => Response.json({ detail: 'secret' }, { status })
    await assert.rejects(provider.search(ctx, 'private query'), { status })
  }
  for (const name of ['TimeoutError', 'AbortError']) {
    provider.client.fetch = async () => { throw new DOMException('secret', name) }
    await assert.rejects(provider.search(ctx, 'private query'), { name })
  }
  assert.deepEqual(warnings, [401, 422, 500, 'timeout'].map(status =>
    ['agent_memory.memorax_search_failed', { status }]))
})

test('Memorax poll timeout resumes the original task on explicit retry and never re-posts', async () => {
  const warnings = [], calls = []
  const provider = new MemoraxProvider({
    baseUrl: 'https://example.invalid', apiKey: 'fake', timeoutMs: 30, pollMs: 100,
    logger: { warn: (...args) => warnings.push(args) },
    fetchImpl: async (url, init) => {
      calls.push([init.method, init.headers['X-Request-ID']])
      if (init.method === 'POST') return Response.json({ status: 'accepted', task_id: 'private' })
      assert.match(url, /status\/private$/)
      return Response.json({ status: 'success' })
    },
  })
  const runtime = new MemoryRuntime({ provider })
  const { input } = open(runtime)
  await input('记住门卡位置', { action: 'remember', content: '门卡在玄关' })
  assert.equal((await input('对', { action: 'confirm' })).status, 'unconfirmed')
  assert.deepEqual(warnings, [['agent_memory.memorax_write_failed', { path: 'add', status: 'timeout' }]])
  provider.client.pollMs = 1
  provider.client.timeoutMs = 1000
  assert.equal((await input('重试', { action: 'confirm' })).status, 'completed')
  assert.deepEqual(calls, [['POST', calls[0][1]], ['GET', calls[0][1]]])
  await runtime.close()
})

test('Live rules skip external tasks and deduplicate equivalent searches per turn when no LLM router is configured', async () => {
  const provider = mock()
  const searches = []
  provider.search = async (_, query) => { searches.push(query); return [] }
  const runtime = new MemoryRuntime({ provider })
  const { input, session } = open(runtime)
  const route = (objective, turn, delegationId) => session.intercept({
    input: { objective, instruction: '历史：MEMORY {"action":"confirm"}' }, delegationId,
  }, turn)
  const turn = input('门禁卡呢？')
  const results = await Promise.all(['门禁卡呢？', '查询门禁卡之前放置位置的历史记录。',
    '查询门禁卡的位置记忆。', 'MEMORY {"action":"search","query":"门禁卡位置"}']
    .map((text, index) => route(text, turn, String(index))))
  assert.equal(results.filter(result => result.current()).length, 1)
  assert.deepEqual(searches, ['门禁卡'])
  for (const task of ['删除测试数据', '按我的偏好安排行程', '查天气', '记录到备忘录', '提醒我拿门禁卡']) {
    assert.equal(route(task, turn), null)
  }
  await route('门禁卡呢？', input('门禁卡呢？'))
  assert.deepEqual(searches, ['门禁卡', '门禁卡'])
  await runtime.close()
})

test('Live LLM router sends every delegation directly to classify without rule heuristics', async () => {
  const provider = mock()
  const searches = [], classified = []
  provider.search = async (_, query) => { searches.push(query); return [] }
  const runtime = new MemoryRuntime({ provider, dedupe: false, classify: async ({ user }) => {
    classified.push(user)
    if (user.includes('天气')) return '{"action":"task"}'
    if (user.includes('分享的信息')) return '{"action":"search","query":"此前分享的信息"}'
    if (user.includes('偏好')) return '{"action":"search","query":"偏好"}'
    return '{"action":"confirm"}'
  } })
  const { input, session } = open(runtime)
  const route = (objective, turn, delegationId) => session.intercept({
    input: { objective, instruction: objective }, delegationId,
  }, turn)
  assert.equal(await route('查天气', input('查天气'), '1'), null)
  const recalled = await route('检索当前会话中用户此前分享的信息。', input('我之前说过什么'), '2')
  assert.equal(recalled.current(), true)
  const ambiguous = '我之前有什么偏好来着'
  await route(ambiguous, input(ambiguous), '3')
  const invalid = await route('你还记得吗', input('你还记得吗'), '4')
  assert.match(invalid.content, /重新说明/u)
  assert.deepEqual(searches, ['此前分享的信息', '偏好'])
  assert.deepEqual(classified, ['查天气', '检索当前会话中用户此前分享的信息', ambiguous, '你还记得吗'])
  await runtime.close()
})

test('LiveMemory allows repeated searches in the same turn when dedupe is disabled', async () => {
  const provider = mock()
  const searches = []
  provider.search = async (_, query) => { searches.push(query); return [] }
  const runtime = new MemoryRuntime({ provider, dedupe: false })
  const { input, session } = open(runtime)
  const route = (objective, turn, delegationId) => session.intercept({
    input: { objective, instruction: objective }, delegationId,
  }, turn)
  const turn = input('门禁卡呢？')
  const first = await route('门禁卡呢？', turn, '1')
  assert.equal(first.current(), true)
  const second = await route('查询门禁卡的位置记忆。', turn, '2')
  assert.equal(second.current(), true)
  const explicit = await route('查询个人记忆：上次安排的会议和文件', turn, '3')
  assert.equal(explicit.current(), true)
  assert.deepEqual(searches, ['门禁卡', '门禁卡', '上次安排的会议和文件'])
  await runtime.close()
})

test('Live search delegation survives new turns and concurrent lookups but cancels on disconnect or invalidation', async () => {
  const provider = mock()
  const pending = []
  provider.search = (_ctx, query) => new Promise((resolve, reject) => {
    const entry = { query, resolve, reject, aborted: false }
    _ctx.signal?.addEventListener('abort', () => {
      entry.aborted = true
      reject(new DOMException('aborted', 'AbortError'))
    }, { once: true })
    pending.push(entry)
  })
  const runtime = new MemoryRuntime({ provider, dedupe: false })
  const { input, session, turns } = open(runtime)
  const firstTurn = input('我之前做过什么？')
  const first = session.intercept({ input: { objective: '查询个人记忆：之前做过的事' }, delegationId: 'd1' }, firstTurn)
  const second = session.intercept({ input: { objective: '查询个人记忆：门禁卡位置' }, delegationId: 'd2' }, firstTurn)
  // Full-duplex speech fragments, new turns and interrupts must not cancel Live searches.
  input('我觉得我们这')
  turns.advanceBoundary()
  session.interrupt()
  assert.equal(pending.length, 2)
  assert.equal(pending[0].aborted, false)
  assert.equal(pending[1].aborted, false)
  pending[0].resolve([{ id: '1', content: '做过记忆方案实验', source: 'memorax' }])
  pending[1].resolve([{ id: '2', content: '门禁卡在玄关', source: 'memorax' }])
  const [r1, r2] = await Promise.all([first, second])
  assert.equal(r1.kind, 'result')
  assert.equal(r1.current(), true)
  assert.match(r1.content, /记忆方案实验/u)
  assert.equal(r2.kind, 'result')
  assert.equal(r2.current(), true)
  assert.match(r2.content, /门禁卡在玄关/u)
  // Disconnect cancels in-flight Live searches and invalidates queued updates.
  const third = session.intercept({ input: { objective: '查询个人记忆：出行偏好' }, delegationId: 'd3' }, input('偏好呢'))
  session.disconnect()
  assert.equal(pending[2].aborted, true)
  assert.equal((await third).current(), false)
  assert.equal(r1.current(), false)
  // Realtime tool search keeps its existing interrupt cancellation behavior.
  const toolTurn = input('查一下门禁卡')
  const toolSearch = session.handleTool({ action: 'search', query: '门禁卡' }, { turnId: toolTurn.turnId })
  session.interrupt()
  assert.equal(pending[3].aborted, true)
  assert.equal((await toolSearch).status, 'cancelled')
  await runtime.close()
})

test('a confirmation after cancellation requests a fresh draft and fresh consent', async t => {
  const provider = mock()
  const runtime = new MemoryRuntime({ provider })
  t.after(() => runtime.close())
  const { input } = open(runtime)
  const confirm = { action: 'confirm' }
  await input('记一下我想坐靠窗', { action: 'remember', content: '坐靠窗' })
  await input('算了', { action: 'cancel' })
  const result = await input('确认保存', confirm)
  assert.equal(result.status, 'clarify')
  assert.equal(result.reason, 'missing_draft')
  assert.match(result.message, /重新调用 remember.*复述.*确认/u)
  const next = await input('改成靠过道', { action: 'remember', content: '坐靠过道' })
  assert.equal(next.status, 'confirm_required')
  assert.deepEqual(await provider.search(ctx, '靠过道'), [])
  assert.equal((await input('对', confirm)).status, 'completed')
  assert.deepEqual((await provider.search(ctx, '靠过道')).map(m => m.content), ['坐靠过道'])
})

test('Realtime accepts contextual drafts before ASR and waits for explicit consent before writing', async t => {
  const provider = mock()
  const runtime = new MemoryRuntime({ provider })
  t.after(() => runtime.close())
  const turns = new RealtimeTurnState(), transcripts = new TurnTranscripts(), cards = []
  const session = runtime.createSession({ ownerId: ctx.userId, sessionId: 'speech', turns, transcripts,
    getFrontend: () => ({}), onStatus: event => cards.push(event) })
  const tool = (turn, args) => session.toolSource.execute('agent_memory', args, turn)
  const begin = id => {
    const turn = turns.beginManual(id).context
    session.beginTurn(id)
    return turn
  }
  const finish = (turn, transcript) => {
    transcripts.record(turn.turnId, transcript)
    session.input({ ...turn, transcript })
    return turn
  }
  const waits = t.mock.method(transcripts, 'transcript')
  const first = begin('first')
  const draft = await tool(first, { action: 'remember', content: '出差优先东航' })
  assert.equal(draft.content, '出差优先东航')
  assert.equal(waits.mock.callCount(), 0)
  finish(first, '以后优先第一个。')
  const confirm = { action: 'confirm' }
  assert.equal((await tool(first, confirm)).status, 'clarify')
  const correction = finish(begin('correction'), '还是第二个吧。')
  const revised = await tool(correction, { action: 'remember', content: '出差优先南航' })
  assert.equal(revised.status, 'confirm_required')
  assert.equal(cards.at(-1).detail, '保存「出差优先南航」')
  assert.equal((await tool(finish(begin('ack'), '恩恩。'), confirm)).status, 'confirm_required')
  const yes = begin('yes')
  const saving = tool(yes, confirm)
  assert.deepEqual(waits.mock.calls.at(-1).arguments, ['yes', 5000])
  assert.equal(provider.users.size, 0)
  finish(yes, '对的，记住吧。')
  assert.equal((await saving).status, 'completed')
  assert.equal((await tool(yes, confirm)).status, 'clarify')
  const search = { action: 'search', query: '出差' }
  const read = await tool(finish(begin('search'), '出差首选哪家？'), search)
  assert.deepEqual(read.items.map(m => m.content), ['出差优先南航'])
  assert.equal(cards.at(-1).detail, revised.content)
  const change = finish(begin('change'), '以后换第三个吧。')
  const update = await tool(change, { action: 'remember', content: '出差优先国航' })
  assert.equal(update.status, 'confirm_required')
  assert.equal(update.content, '出差优先国航')
  assert.equal((await tool(finish(begin('ok'), '确认修改'), confirm)).status, 'completed')
  assert.deepEqual((await provider.search(ctx, '出差')).map(m => m.content), [update.content])
  const forget = begin('forget')
  const remove = await tool(forget, { action: 'forget', query: '出差偏好' })
  assert.equal(remove.query, '出差偏好')
  assert.match(cards.at(-1).detail, /删除.*出差偏好.*全部/u)
  finish(forget, '忘掉刚才那条。')
  assert.equal((await tool(finish(begin('delete'), '好，删掉吧。'), confirm)).status, 'completed')
  assert.equal((await tool(finish(begin('check'), '出差首选哪家？'), search)).status, 'not_found')
  assert.deepEqual(cards.filter(e => e.status === 'saving').map(e => e.action), ['remember', 'remember', 'forget'])
  assert.deepEqual(cards.filter(e => e.ok === true).map(e => e.action), ['remember', 'remember', 'forget'])
  assert.equal(cards.at(-1).status, 'not_found')
})

test('Realtime exposes only semantic tools and reports a forget miss without claiming success', async t => {
  const runtime = new MemoryRuntime({ provider: mock() })
  t.after(() => runtime.close())
  const { session, input } = open(runtime)
  const cards = []
  session.onStatus = event => cards.push(event)
  const { properties } = session.toolSource.tools()[0].definition.function.parameters
  assert.deepEqual(properties.action.enum, ['search', 'remember', 'forget', 'confirm', 'cancel', 'skip'])
  assert.deepEqual(Object.keys(properties), ['action', 'query', 'content'])
  const tool = (turn, args) => session.toolSource.execute('agent_memory', args, turn)
  for (const action of ['update', 'delete', 'select']) {
    assert.equal((await tool(input('这条'), { action, query: '门卡' })).status, 'clarify')
  }
  const forget = input('忘掉门卡')
  await tool(forget, { action: 'forget', query: '门卡' })
  assert.equal((await tool(forget, { action: 'confirm' })).status, 'clarify')
  assert.equal((await tool(input('确认删除'), { action: 'confirm' })).status, 'not_found')
  assert.equal(session.pending, null)
  assert.equal(cards.at(-1).status, 'not_found')
  assert.equal(cards.some(e => e.ok === true), false)
})

test('Realtime rejects malformed drafts and ignores interrupted and failed writes', async () => {
  const provider = mock()
  provider.remember = async () => ({ ok: false, error: 'unconfirmed' })
  const runtime = new MemoryRuntime({ provider })
  const { session, input, turns } = open(runtime)
  const cards = []
  session.onStatus = event => cards.push(event)
  const tool = (turn, op) => session.toolSource.execute('agent_memory', op, turn)
  const allergy = { action: 'remember', content: '我对花生过敏' }
  assert.equal((await tool(input('这条别保存'), allergy)).status, 'skipped')
  const early = turns.beginManual('early').context
  session.beginTurn(early.turnId)
  await tool(early, allergy)
  session.transcripts.record(early.turnId, '这条别保存')
  session.input({ ...early, transcript: '这条别保存' })
  assert.equal(cards.at(-1).status, 'skipped')
  assert.equal((await tool(input('对'), { action: 'confirm' })).status, 'clarify')
  await tool(input('我对前一种过敏'), allergy)
  input('等等，说错了。')
  assert.equal(session.pending, null)
  const correction = input('其实是后面那个。')
  const content = '我对腰果过敏'
  assert.equal((await tool(correction, { action: 'remember', query: '过敏', content })).status, 'clarify')
  assert.equal(session.pending, null)
  const draft = await tool(correction, { action: 'remember', content })
  assert.equal(draft.content, content)
  const result = await tool(input('确认保存'), { action: 'confirm' })
  assert.equal(result.status, 'unconfirmed')
  assert.equal(cards.at(-1).ok, false)
  assert.equal(cards.some(e => e.status === 'completed'), false)
  const waiting = turns.beginManual('late').context
  session.beginTurn('late')
  const pending = tool(waiting, { action: 'confirm' })
  input('换个话题')
  session.transcripts.record('late', '确认保存')
  assert.equal((await pending).status, 'cancelled')
  assert.equal(cards.at(-1).status, 'unconfirmed')
  await runtime.close()
})

test('continuous duplex Live keeps in-flight memory search alive across overlapping utterances until boundary', async () => {
  const provider = mock(40)
  const runtime = new MemoryRuntime({ provider })
  await provider.remember(ctx, { content: '门卡在书房蓝盒子' })
  const frontend = {
    provider: { key: 'dashscope-live' },
    capabilities: { concurrentVoicePlayback: true, nativeDelegation: true },
  }
  const { session, turns, transcripts } = open(runtime, 'live-continuous', frontend)
  const first = turns.beginVoice('asr-1', { continuous: true }).context
  turns.commit(first)
  session.beginTurn(first.turnId)
  const pendingSearch = session.intercept(
    { delegationId: 'd1', input: { objective: 'MEMORY {"action":"search","query":"门卡"}' } },
    first,
  )
  // An overlapping user utterance starts before the memory search returns.
  const second = turns.beginVoice('asr-2', { continuous: true }).context
  turns.commit(second)
  session.beginTurn(second.turnId)
  transcripts.record(second.turnId, '哦等一下')
  session.input({ ...second, transcript: '哦等一下' })

  const update = await pendingSearch
  assert.equal(update.current(), true)
  assert.match(update.content, /门卡在书房蓝盒子/u)

  // Explicit disconnect/boundary still invalidates it.
  session.disconnect()
  turns.advanceBoundary()
  assert.equal(update.current(), false)
  await runtime.close()
})

test('disabling writeGuard bypasses Gateway ASR regex gates for remember, forget and confirm', async () => {
  const provider = mock()
  const runtime = new MemoryRuntime({
    provider,
    dedupe: false,
    writeGuard: false,
    classify: async ({ user }) => {
      if (user.includes('三文鱼寿司') && !user.includes('待确认')) {
        return '{"action":"remember","content":"最喜欢吃三文鱼寿司"}'
      }
      if (user.includes('删掉关于寿司')) {
        return '{"action":"forget","query":"寿司"}'
      }
      return '{"action":"confirm"}'
    },
  })
  const frontend = {
    provider: { key: 'dashscope-live' },
    capabilities: { concurrentVoicePlayback: true, nativeDelegation: true },
  }
  const { session, turns, transcripts } = open(runtime, 'live-no-guard', frontend)
  // Turn 1: casual phrasing that would fail statement() regex AND no completed ASR yet.
  const t1 = turns.beginVoice('asr-1', { continuous: true }).context
  turns.commit(t1)
  const draft = await session.intercept(
    { delegationId: 'd1', input: { objective: '哦ok那你帮我记一下最喜欢吃三文鱼寿司' } },
    t1,
  )
  assert.equal(draft.current(), true)
  assert.match(draft.content, /请确认.*最喜欢吃三文鱼寿司/u)

  // Turn 2: casual confirmation that would fail draftReply() regex must not wipe pending or block confirm.
  const t2 = turns.beginVoice('asr-2', { continuous: true }).context
  turns.commit(t2)
  transcripts.record(t2.turnId, '是的，晚上打算吃寿司，最喜欢三文鱼寿司，帮我存一下谢谢')
  session.input({ ...t2, transcript: '是的，晚上打算吃寿司，最喜欢三文鱼寿司，帮我存一下谢谢' })
  assert.ok(session.pending, 'pending draft must stay intact when writeGuard is disabled')
  const saved = await session.intercept(
    { delegationId: 'd2', input: { objective: '用户确认保存三文鱼寿司偏好' } },
    t2,
  )
  assert.match(saved.content, /已保存/u)
  assert.deepEqual((await provider.search(ctx, '三文鱼寿司')).map(m => m.content), ['最喜欢吃三文鱼寿司'])

  // Turn 3 + 4: forget + natural confirm without ASR regex gate.
  const t3 = turns.beginVoice('asr-3', { continuous: true }).context
  turns.commit(t3)
  const forgetDraft = await session.intercept(
    { delegationId: 'd3', input: { objective: '帮我删掉关于寿司的记录' } },
    t3,
  )
  assert.match(forgetDraft.content, /请确认.*寿司/u)
  const t4 = turns.beginVoice('asr-4', { continuous: true }).context
  turns.commit(t4)
  const forgotten = await session.intercept(
    { delegationId: 'd4', input: { objective: '用户同意删除' } },
    t4,
  )
  assert.match(forgotten.content, /已删除/u)
  assert.deepEqual(await provider.search(ctx, '三文鱼寿司'), [])
  await runtime.close()
})

test('Live intercepted memory operations emit action, params, items and return value while background tasks do not', async () => {
  const provider = mock()
  await provider.remember(ctx, { content: '门卡在书房蓝盒子', source: 'user-confirmed' })
  const runtime = new MemoryRuntime({
    provider,
    dedupe: false,
    writeGuard: false,
    classify: async ({ user }) => {
      if (user.includes('门卡')) return '{"action":"search","query":"门卡"}'
      if (user.includes('三文鱼寿司') && !user.includes('待确认')) {
        return '{"action":"remember","content":"最喜欢三文鱼寿司"}'
      }
      if (user.includes('确认保存')) return '{"action":"confirm"}'
      return '{"action":"task"}'
    },
  })
  const frontend = {
    provider: { key: 'dashscope-live' },
    capabilities: { concurrentVoicePlayback: true, nativeDelegation: true },
  }
  const { session, turns } = open(runtime, 'live-ui-status', frontend)
  const cards = []
  session.onStatus = event => cards.push(event)

  // Background task delegation is NOT intercepted and emits no memory status.
  const t0 = turns.beginVoice('asr-0', { continuous: true }).context
  turns.commit(t0)
  const bg = await session.intercept(
    { delegationId: 'd-bg', input: { objective: '帮我查一下今天杭州天气' } },
    t0,
  )
  assert.equal(bg, null)
  assert.equal(cards.length, 0)

  // Search delegation emits action, query param, items, result and durationMs.
  const t1 = turns.beginVoice('asr-1', { continuous: true }).context
  turns.commit(t1)
  await session.intercept(
    { delegationId: 'd-search', input: { objective: '查询门卡位置' } },
    t1,
  )
  const searchCard = cards.at(-1)
  assert.equal(searchCard.id, 'd-search')
  assert.equal(searchCard.action, 'search')
  assert.equal(searchCard.status, 'found')
  assert.deepEqual(searchCard.params, { query: '门卡' })
  assert.deepEqual(searchCard.items.map(item => item.content), ['门卡在书房蓝盒子'])
  assert.match(searchCard.result, /门卡在书房蓝盒子/u)
  assert.equal(typeof searchCard.durationMs, 'number')

  // Remember draft + confirm emit content param and receipt on saving and completion.
  const t2 = turns.beginVoice('asr-2', { continuous: true }).context
  turns.commit(t2)
  await session.intercept(
    { delegationId: 'd-draft', input: { objective: '保存最喜欢三文鱼寿司' } },
    t2,
  )
  const draftCard = cards.at(-1)
  assert.equal(draftCard.id, 'd-draft')
  assert.equal(draftCard.action, 'remember')
  assert.equal(draftCard.status, 'confirm_required')
  assert.deepEqual(draftCard.params, { content: '最喜欢三文鱼寿司' })
  assert.match(draftCard.result, /请确认.*最喜欢三文鱼寿司/u)

  const t3 = turns.beginVoice('asr-3', { continuous: true }).context
  turns.commit(t3)
  await session.intercept(
    { delegationId: 'd-confirm', input: { objective: '用户确认保存' } },
    t3,
  )
  const confirmCards = cards.filter(e => e.id === 'd-confirm')
  assert.equal(confirmCards.length, 2)
  assert.equal(confirmCards[0].status, 'saving')
  assert.deepEqual(confirmCards[0].params, { content: '最喜欢三文鱼寿司' })
  assert.equal(confirmCards[1].status, 'completed')
  assert.equal(confirmCards[1].ok, true)
  assert.deepEqual(confirmCards[1].params, { content: '最喜欢三文鱼寿司' })
  assert.match(confirmCards[1].result, /已完成，记忆已保存/u)
  assert.equal(typeof confirmCards[1].durationMs, 'number')
  await runtime.close()
})

test('model-driven draft and confirm works without rule checks, extra-field rejection, or turn limits', async () => {
  const provider = mock()
  const runtime = new MemoryRuntime({ provider })
  const { session, turns } = open(runtime, 'model-driven-confirm')
  const cards = []
  session.onStatus = event => cards.push(event)
  const tool = (turn, args, callId) => session.toolSource.execute('agent_memory', args, { ...turn, callId })

  // Same-turn remember + confirm with extra empty fields and no ASR transcript.
  const t1 = turns.beginVoice('asr-1', { continuous: true }).context
  turns.commit(t1)
  const draft = await tool(t1, { action: 'remember', content: '最喜欢吃三文鱼寿司', query: '' }, 'call_1')
  assert.equal(draft.status, 'confirm_required')
  assert.equal(draft.content, '最喜欢吃三文鱼寿司')

  // ASR text matching old skip/non-confirm phrases does not wipe pending draft.
  session.input({ ...t1, transcript: '嗯嗯好的顺便别保存别的' })
  assert.ok(session.pending)

  // Confirm in the exact same turn (no turn restriction) with extra content field succeeds.
  const saved = await tool(t1, { action: 'confirm', content: '最喜欢吃三文鱼寿司' }, 'call_2')
  assert.equal(saved.status, 'completed')
  assert.deepEqual((await provider.search(ctx, '三文鱼寿司')).map(m => m.content), ['最喜欢吃三文鱼寿司'])

  // Same-turn forget + confirm also succeeds without turn or ASR restriction.
  const forgetDraft = await tool(t1, { action: 'forget', query: '三文鱼寿司', content: '' }, 'call_3')
  assert.equal(forgetDraft.status, 'confirm_required')
  const forgotten = await tool(t1, { action: 'confirm' }, 'call_4')
  assert.equal(forgotten.status, 'completed')
  assert.deepEqual(await provider.search(ctx, '三文鱼寿司'), [])

  // Explicit model cancel clears draft, and confirm without draft asks to create one.
  await tool(t1, { action: 'remember', content: '临时测试' }, 'call_5')
  assert.equal((await tool(t1, { action: 'cancel' }, 'call_6')).status, 'skipped')
  assert.equal((await tool(t1, { action: 'confirm' }, 'call_7')).status, 'clarify')
  assert.ok(cards.some(e => e.id === 'call_2' && e.status === 'completed' && e.ok === true))
  assert.ok(cards.some(e => e.id === 'call_4' && e.status === 'completed' && e.ok === true))
  await runtime.close()
})
