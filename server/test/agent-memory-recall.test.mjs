import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createAgentMemoryModule } from '../src/agent-memory/module.mjs'
import { buildFrontendInstructions } from '../src/frontend/frontend-tools.mjs'
import { ToolCallHandler } from '../src/frontend/tools/tool-call-handler.mjs'

function setup(t, enabled) {
  const dir = mkdtempSync(join(tmpdir(), 'recall-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = { stateDirectory: dir, agentMemoryDebugRecall: enabled, agentMemoryProvider: 'memorax',
    memoraxBaseUrl: 'https://example.invalid', memoraxApiKey: 'private-key', memoraxApiMode: 'preview' }
  const warnings = []
  const { services: { agentMemory: runtime } } = createAgentMemoryModule({
    config, logger: { info() {}, warn: (...args) => warnings.push(args) },
  })
  const calls = []
  const memories = [
    { id: '1', type: 'bucket', name: 'profile', content: ['[history] old', '[preference] current'] },
    { id: '2', type: 'summary', content: 'a'.repeat(800) + 'trimmed' },
  ]
  runtime.provider.client.fetch = async (_, { body }) => {
    calls.push(JSON.parse(body).query)
    return Response.json({ success: true, data: { status: 'complete', memories, rendered_memories: 'rendered' } })
  }
  const scope = { ownerId: 'user', sessionId: 'session' }
  const session = runtime.createSession({ ...scope, turns: { turnGeneration: 1 }, getFrontend: () => ({}) })
  const file = join(dir, 'logs', 'agent-memory-recall.jsonl')
  const read = () => readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  return { file, read, runtime, session, scope, memories, warnings, calls }
}

test('recall content logging is opt-in', async t => {
  const { session, runtime, file, warnings } = setup(t)
  await session.initialize()
  await session.handleTool({ action: 'search', query: 'private' }, { turnId: 't' })
  await runtime.close()
  assert.equal(existsSync(file), false)
  assert.deepEqual(warnings, [])
})

test('recall trace separates raw hits from opening, projected tool, Live and task inputs', async t => {
  const { runtime, session, scope, file, read, memories, calls } = setup(t, true)
  await session.initialize()
  const instructions = buildFrontendInstructions({ agentMemory: session.snapshot })
  let sent
  const handler = new ToolCallHandler({
    ...scope, frontendToolSources: [session.toolSource],
    getTurnId: () => 't', getTurnGeneration: () => 1,
    getFrontend: () => ({ sendFunctionOutput: async (_, output) => { sent = output } }),
    turnCitations: { project: (_, value) => ({ ...value, projected: true }) },
  })
  await handler.handle({ name: 'agent_memory', call_id: 'c', arguments: '{"action":"search","query":"what"}' },
    { turnId: 't', turnGeneration: 1 })
  const update = await session.intercept({ delegationId: 'd',
    input: { objective: 'MEMORY {"action":"search","query":"live"}' } }, { turnId: 'next', turnGeneration: 1 })
  const work = await runtime.prepareWorkContext({ objective: 'work' }, scope)
  await runtime.close()
  const entries = read()
  assert.equal(statSync(file).mode & 0o077, 0)
  assert.deepEqual(entries.map(e => e.phase), ['opening', 'search', 'search', 'work'])
  assert.deepEqual(entries.map(e => e.query), calls)
  assert.ok(entries.every(e => e.sessionId === 'session' && Number.isFinite(e.durationMs) && e.durationMs >= 0))
  assert.equal(new Set(entries.map(e => e.requestId)).size, 4)
  assert.ok(!JSON.stringify(entries).includes('private-key'))
  const [opening, search, live, task] = entries
  assert.ok(instructions.includes(opening.modelInput))
  assert.match(opening.modelInput, /current/)
  assert.doesNotMatch(opening.modelInput, /old|trimmed/)
  assert.deepEqual(opening.raw.memories, memories)
  assert.equal(search.raw.rendered_memories, 'rendered')
  assert.equal(search.callId, 'c')
  assert.equal(search.turnId, 't')
  assert.deepEqual(search.modelInput, sent)
  assert.equal(sent.items[1].content.length, 800)
  assert.equal(live.modelInput, update.content)
  assert.equal(task.modelInput, work)
})

test('failed recall excludes untrusted response contents and reports interrupted turns', async t => {
  const { runtime, session, read } = setup(t, true)
  runtime.provider.client.fetch = async () => Response.json({ status: 'complete', memories: [
    { id: 'x', type: 'summary', user_id: 'another', content: 'private-other' },
  ] })
  await session.initialize()
  const op = session.handleTool({ action: 'search', query: 'q' }, { turnId: 't' })
  session.interrupt()
  await op
  await runtime.close()
  const entries = read()
  assert.deepEqual(entries.map(e => e.status), ['unavailable', 'cancelled'])
  assert.equal(entries[0].modelInput, null)
  assert.ok(!JSON.stringify(entries).includes('private-other'))
})
