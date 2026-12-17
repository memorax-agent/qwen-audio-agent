// Real Mobile React UI -> authenticated Gateway -> Unix WebSocket daemon double.
// No external models, production task state or existing coding threads are used.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { WebSocketServer } from 'ws'
import { chromium } from 'playwright'
import { createServer as createViteServer } from 'vite'
import { createGatewayApplication } from '../../server/src/app/gateway-application.mjs'
import { config } from '../../server/src/core/config.mjs'
import { TaskStore } from '../../server/src/task/task-store.mjs'
import { TaskManager } from '../../server/src/task/task-manager.mjs'
import { SessionJournalRegistry } from '../../server/src/session/session-journal-registry.mjs'
import { ConversationSync } from '../../server/src/conversation/conversation-sync.mjs'
import { createRealtimeProviderRegistry } from '../../server/src/voice/providers/provider-registry.mjs'
import { openAiCompatibleProtocol } from '../../server/src/voice/providers/openai-compatible-protocol.mjs'

const root = resolve(import.meta.dirname, '../..')
const directory = mkdtempSync(join(tmpdir(), 'qwen-codex-app-'))
const artifacts = process.env.QWEN_APP_TEST_ARTIFACTS || join(tmpdir(), 'qwen-codex-app-results')
mkdirSync(artifacts, { recursive: true })
const calls = [], failures = []
const threads = ['thread-one', 'thread-two']
const history = new Map(threads.map(id => [id, [{ item: { id: `${id}-hello`, type: 'agentMessage', text: `Result from ${id}` } }]]))
const queues = new Map(threads.map(id => [id, []]))
const daemonServer = createServer()
const paneSocket = join(directory, 'panes.sock')
const paneServer = createServer((_req, res) => {
  res.end(JSON.stringify([{
    session: 'workbench', address: 'workbench:0.0', cwd: '/isolated/test', title: 'thread-one',
  }]))
})
const daemon = new WebSocketServer({ server: daemonServer })
let application, vite, browser, page, upstream
let sequence = 0
const sockets = new Set()
const socketPath = join(directory, 'codex.sock')
const send = (ws, value) => ws.send(JSON.stringify(value))
daemon.on('connection', ws => {
  sockets.add(ws)
  ws.on('close', () => sockets.delete(ws))
  ws.on('message', raw => {
    const message = JSON.parse(raw)
    const { method, params = {} } = message
    calls.push(message)
    if (message.id == null || !method) return
    let result = {}
    if (method === 'thread/loaded/list') result = { data: threads }
    if (method === 'thread/read') result = { thread: { id: params.threadId, name: params.threadId, cwd: '/isolated/test', status: { type: sequence && !queues.get(params.threadId)?.length ? 'active' : 'idle' } } }
    if (method === 'thread/items/list') result = { data: history.get(params.threadId), nextCursor: null }
    if (method === 'thread/queue/add') {
      const item = { id: `queue-${++sequence}` }
      queues.get(params.threadId).push(item)
      history.get(params.threadId).unshift({ item: { id: `user-${sequence}`, type: 'userMessage', content: params.input } })
      result = { queuedSubmission: item }
    }
    if (method === 'thread/queue/list') result = { data: queues.get(params.threadId) }
    if (method === 'thread/queue/start') queues.get(params.threadId).shift()
    if (method === 'thread/turns/list') result = { data: [{ id: 'isolated-turn', status: 'inProgress' }] }
    send(ws, { id: message.id, result })
  })
})
const agent = {
  enabled: false, describe: () => ({ configured: false, enabled: false, protocol: 'none', label: 'No backend', capabilities: {} }),
  start: async () => ({ ok: false, configured: false }), health: async () => ({ ok: false, configured: false }),
  submit: async () => { throw Error('No task backend in this test') }, status: async () => null,
  cancel: async () => ({}), respondAuthorization: async () => ({}), respondInput: async () => ({}),
  subscribe: () => () => {}, close: async () => {}, canRecoverDelegatedWork: () => false, recoverDelegatedWork: async () => null,
}
try {
  await new Promise(resolveListen => daemonServer.listen(socketPath, resolveListen))
  await new Promise(resolveListen => paneServer.listen(paneSocket, resolveListen))
  upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(upstream, 'listening')
  upstream.on('connection', ws => {
    send(ws, { type: 'session.created' })
    ws.on('message', raw => { if (JSON.parse(raw).type === 'session.update') send(ws, { type: 'session.updated' }) })
  })
  const provider = {
    key: 'codex-app-test', label: 'Offline test voice', visibility: 'gateway-only', inputSampleRate: 16000, outputSampleRate: 24000,
    protocol: openAiCompatibleProtocol, model: () => 'offline-fixture', voice: () => null, isConfigured: () => true,
    url: () => `ws://127.0.0.1:${upstream.address().port}/realtime`, headers: () => ({}), classifyError: () => 'other',
    buildSession: () => ({}), buildSpeakResponse: () => ({}), buildResultInjection: () => ({}), buildPermissionInjection: () => ({}),
  }
  const testConfig = {
    ...config, host: '127.0.0.1', port: 0, personalOwnerId: 'user_codex_test', codexSocket: socketPath,
    codexPaneSocket: paneSocket,
    dataDirectory: directory, stateDirectory: join(directory, 'state'), gatewayDeviceStatePath: join(directory, 'devices.json'),
    gatewayAccessToken: '', gatewayAccessKeys: '', memoryAutoEnabled: false, preferenceLearningEnabled: false,
    sessionDigestEnabled: false, domainLibraryEnabled: false, reminderSchedulerEnabled: false, sleepTimeoutMs: 0,
    webSearchProvider: 'none', webSearchMcpUrl: '', allowedOrigins: [],
  }
  const taskStore = new TaskStore({ filePath: join(directory, 'tasks.json') })
  const sessionJournal = new SessionJournalRegistry({ directory: join(directory, 'sessions') })
  application = createGatewayApplication({
    config: testConfig, agent, publicEndpoint: null, parentPort: null, autoStart: false,
    conversationSync: new ConversationSync(), taskStore, sessionJournal,
    taskManager: new TaskManager({ store: taskStore, sessionJournal }), frontendMcp: null, frontendOpenApi: null,
    realtimeProviderRegistry: createRealtimeProviderRegistry({ providers: [provider] }), realtimeProvider: provider.key,
  })
  application.start()
  if (!application.server.listening) await once(application.server, 'listening')
  const gatewayUrl = `http://127.0.0.1:${application.server.address().port}`
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(directory, 'key.pem'), '-out', join(directory, 'cert.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' })
  vite = await createViteServer({ root: join(root, 'mobile'), server: {
    host: '127.0.0.1', port: 0, https: { key: readFileSync(join(directory, 'key.pem')), cert: readFileSync(join(directory, 'cert.pem')) },
    proxy: { '/api': { target: gatewayUrl, ws: true } },
  } })
  await vite.listen()
  const url = vite.resolvedUrls.local[0].replace(/\/$/, '')
  testConfig.allowedOrigins.push(url)
  const paired = await fetch(`${gatewayUrl}/api/access/devices`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: url, device: { type: 'mobile', label: 'Isolated app test' } }) })
  assert.equal(paired.status, 201)
  console.log('pairing credential issued')
  const connection = await paired.json()
  writeFileSync(join(directory, 'connection-shape.json'), JSON.stringify(Object.keys(connection)))
  const code = connection.connection_url || connection.connectionUrl || connection.url || connection.connection_code
  assert.ok(code, `Unknown pairing response shape: ${Object.keys(connection)}`)
  browser = await chromium.launch({ headless: true, ...(process.env.QWEN_APP_TEST_BROWSER ? { executablePath: process.env.QWEN_APP_TEST_BROWSER } : {}), args: ['--disable-gpu', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, locale: 'zh-CN', permissions: ['microphone'] })
  page = await context.newPage()
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => failures.push(error.message))
  await page.goto(url)
  await page.getByPlaceholder('粘贴 Gateway 连接码').fill(code)
  await page.getByRole('button', { name: '连接', exact: true }).click()
  const qwenDraft = page.locator('.multimodal-composer textarea')
  await qwenDraft.fill('Qwen draft')
  await page.getByRole('button', { name: 'Codex 会话', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Codex 会话' })
  const search = panel.getByRole('searchbox')
  await search.fill('workbench')
  await panel.getByText('workbench', { exact: true }).waitFor()
  assert.equal(await panel.locator('.cx-list li button').count(), 1)
  await search.fill('')
  await panel.getByText('workbench', { exact: true }).click()
  await panel.getByText('Result from thread-one', { exact: false }).waitFor()
  await panel.getByRole('textbox', { name: '追加指令' }).fill('isolated test instruction')
  await panel.getByRole('button', { name: '发送到原会话' }).click()
  await panel.getByText('isolated test instruction', { exact: false }).waitFor()
  assert.equal(calls.filter(call => call.method === 'thread/queue/add').length, 1)
  for (const socket of sockets) send(socket, { id: 'approval-1', method: 'item/commandExecution/requestApproval', params: { threadId: 'thread-one', command: 'echo isolated-test' } })
  await panel.getByRole('button', { name: '允许一次' }).click()
  assert.ok(calls.some(call => call.id === 'approval-1' && call.result?.decision === 'accept'))
  for (const socket of sockets) send(socket, { id: 'approval-2', method: 'item/fileChange/requestApproval', params: { threadId: 'thread-one', reason: 'isolated file change' } })
  await panel.getByRole('button', { name: '拒绝', exact: true }).click()
  assert.ok(calls.some(call => call.id === 'approval-2' && call.result?.decision === 'decline'))
  page.once('dialog', dialog => dialog.accept())
  await panel.getByRole('button', { name: '停止当前任务及本客户端排队指令' }).click()
  assert.ok(calls.some(call => call.method === 'turn/interrupt'))
  for (const size of [{ width: 390, height: 844 }, { width: 375, height: 440 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(size)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
    assert.equal(overflow, false, `horizontal overflow at ${size.width}x${size.height}`)
    const submit = panel.getByRole('button', { name: '发送到原会话' })
    await submit.scrollIntoViewIfNeeded()
    const box = await submit.boundingBox()
    assert.ok(box && box.y >= 0 && box.y + box.height <= size.height, 'send button clipped')
    await page.screenshot({ path: join(artifacts, `mobile-${size.width}x${size.height}.png`) })
  }
  // After a daemon disconnect, reads reattach but never repeat writes.
  const resumes = calls.filter(call => call.method === 'thread/resume').length
  for (const socket of sockets) socket.close()
  await page.waitForTimeout(3600)
  assert.ok(calls.filter(call => call.method === 'thread/resume').length > resumes)
  assert.equal(calls.filter(call => call.method === 'thread/queue/add').length, 1)
  await panel.getByRole('button', { name: '会话选项' }).click()
  const interruptCount = calls.filter(call => call.method === 'turn/interrupt').length
  await panel.getByRole('button', { name: '断开连接', exact: true }).click()
  assert.equal(calls.filter(call => call.method === 'turn/interrupt').length, interruptCount)
  await panel.locator('.cx-list li button').nth(1).click()
  await panel.getByText('Result from thread-two', { exact: false }).waitFor()
  assert.equal(await panel.getByText('Result from thread-one', { exact: false }).count(), 0)
  const codexDraft = panel.getByRole('textbox', { name: '追加指令' })
  await codexDraft.fill('Codex draft')
  await page.getByRole('button', { name: 'Qwen', exact: true }).click()
  await qwenDraft.waitFor()
  assert.equal(await qwenDraft.inputValue(), 'Qwen draft')
  await page.getByRole('button', { name: 'Codex 会话', exact: true }).click()
  assert.equal(await codexDraft.inputValue(), 'Codex draft')
  assert.equal(calls.filter(call => call.method === 'thread/queue/add').length, 1)
  await page.getByRole('button', { name: 'Qwen', exact: true }).click()
  await page.reload()
  await page.getByRole('button', { name: 'Codex 会话', exact: true }).click()
  await panel.locator('.cx-list li button').first().waitFor()
  assert.ok(calls.some(call => call.method === 'thread/unsubscribe'))
  assert.deepEqual(failures, [])
  rmSync(join(artifacts, 'failure.txt'), { force: true })
  rmSync(join(artifacts, 'failure.png'), { force: true })
  console.log(JSON.stringify({ ok: true, transport: 'Mobile React → authenticated Gateway → Unix socket daemon double', actions: ['pair', 'list', 'tmux-search', 'attach', 'history', 'send', 'approve', 'decline', 'cancel', 'daemon-reconnect', 'detach', 'switch-thread', 'switch-drafts', 'reload-profile'], artifacts }))
} catch (error) {
  if (page) {
    await page.screenshot({ path: join(artifacts, 'failure.png') }).catch(() => {})
    writeFileSync(join(artifacts, 'failure.txt'), `${error.stack}\n${failures.join('\n')}\n${await page.locator('body').innerText().catch(() => '')}`)
  }
  throw error
} finally {
  await browser?.close()
  await vite?.close()
  await application?.close()
  if (upstream) { for (const client of upstream.clients) client.terminate(); await new Promise(resolveClose => upstream.close(resolveClose)) }
  for (const client of daemon.clients) client.terminate()
  await new Promise(resolveClose => daemon.close(resolveClose))
  await new Promise(resolveClose => daemonServer.close(resolveClose))
  await new Promise(resolveClose => paneServer.close(resolveClose))
  rmSync(directory, { recursive: true, force: true })
}
