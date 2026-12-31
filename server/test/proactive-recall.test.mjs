import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  ProactiveRecallController,
  clauseUpToPunctuation,
  endsWithClausePunctuation,
  endsWithSentencePunctuation,
  extractRewrittenQuery,
  parseDecisionChar,
  weightedTextLength,
} from '../src/agent-memory/proactive-recall.mjs'
import { MemoryRuntime } from '../src/agent-memory/runtime.mjs'
import { createQwenLiveProtocol } from '../src/voice/providers/qwen-live-protocol.mjs'
import { createOpenAiCompatibleStreamCall } from '../src/core/llm/openai-compatible-chat.mjs'
import { dashscopeLiveProvider } from '../src/voice/providers/dashscope-live.mjs'
import { config } from '../src/core/config.mjs'
import { BUILTIN_REALTIME_MODEL_CATALOGS } from '../../shared/realtime-model-catalog.mjs'

function pcmBase64(amplitude, samples = 640) {
  const buf = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i++) buf.writeInt16LE(amplitude, i * 2)
  return buf.toString('base64')
}

const SPEECH_FRAME = pcmBase64(2500)
const SILENT_FRAME = pcmBase64(0)

function createHarness({ streamJudge, searchImpl, noPunctuationGraceMs = 40, fastAsrPauseDebounceMs = 50, pauseSilenceMs = 40, maxHoldMs = 1500 } = {}) {
  let clock = 1000
  const holds = []
  const commentaries = []
  const statuses = []
  const searches = []
  const frontend = {
    connectionId: 'conn-1',
    setAudioHold: held => holds.push(held),
    sendCommentary: content => { commentaries.push(content); return true },
  }
  const memorySession = {
    statusId: id => `conn-1:${id}`,
    onStatus: status => statuses.push(status),
    searchDelegation: async (query, meta) => {
      searches.push({ query, meta })
      if (searchImpl) return searchImpl(query, meta)
      return {
        output: { status: 'found', items: [{ content: '钥匙放在门口地毯底下' }] },
        alive: () => true,
      }
    },
  }
  const controller = new ProactiveRecallController({
    memorySession,
    streamJudge,
    getFrontend: () => frontend,
    getRecentMessages: () => [{ role: 'user', content: '我之前买过一本书' }],
    now: () => clock,
    pauseSilenceMs,
    noPunctuationGraceMs,
    fastAsrPauseDebounceMs,
    maxHoldMs,
  })
  return {
    controller,
    holds,
    commentaries,
    statuses,
    searches,
    advance: ms => { clock += ms },
  }
}

test('helper parsers handle punctuation, Y/N decision, and rewritten query extraction', () => {
  assert.equal(endsWithSentencePunctuation('我钥匙放哪了？'), true)
  assert.equal(endsWithSentencePunctuation('帮我查一下。'), true)
  assert.equal(endsWithSentencePunctuation('我钥匙放哪了'), false)
  assert.equal(endsWithClausePunctuation('我钥匙放哪了，'), true)
  assert.equal(weightedTextLength('一二三四五六七八九十，'), 20)
  assert.equal(weightedTextLength('一二三四五六七八九十一，'), 22)
  assert.equal(weightedTextLength('12345678901234567890,'), 20)
  assert.equal(weightedTextLength('123456789012345678901,'), 21)
  assert.equal(clauseUpToPunctuation('我之前是不是把钥匙放在客厅里了？今'), '我之前是不是把钥匙放在客厅里了？')
  assert.equal(clauseUpToPunctuation('没有标点'), '')
  assert.equal(parseDecisionChar(' Y\n钥匙位置'), 'Y')
  assert.equal(parseDecisionChar('n'), 'N')
  assert.equal(parseDecisionChar('  '), null)
  assert.equal(extractRewrittenQuery('Y\n钥匙存放位置', '我钥匙放哪了'), '钥匙存放位置')
  assert.equal(extractRewrittenQuery('Y', '我钥匙放哪了？'), '我钥匙放哪了')
})

test('triggers immediately on pause when sentence-ending punctuation is already present, stays silently held through Y and search, then injects result and releases hold', async () => {
  const events = []
  let releaseQuery
  const kit = createHarness({
    streamJudge: async ({ onToken }) => {
      events.push('judge_start')
      onToken('Y', 'Y')
      events.push('after_Y')
      await new Promise(resolve => { releaseQuery = resolve })
      onToken('\n钥匙存放位置', 'Y\n钥匙存放位置')
      return 'Y\n钥匙存放位置'
    },
  })

  kit.controller.onTurnStarted('turn-1')
  kit.controller.onClientAudio(SPEECH_FRAME)
  kit.controller.onInputTranscriptDelta({ turnId: 'turn-1', text: '我钥匙放哪了？' })
  kit.advance(50)
  // Silence crosses pauseSilenceMs (40ms): must trigger immediately with NO grace delay!
  kit.controller.onClientAudio(SILENT_FRAME)
  await delay(5)

  assert.deepEqual(events, ['judge_start', 'after_Y'])
  // Stays silently held on Y without injecting any progress/searching commentary!
  assert.deepEqual(kit.holds, [true])
  assert.equal(kit.commentaries.length, 0)
  assert.equal(kit.searches.length, 0)

  // Now finish query rewrite stream -> Memorax search runs -> result commentary injected -> hold released
  releaseQuery()
  await delay(10)
  assert.equal(kit.searches.length, 1)
  assert.equal(kit.searches[0].query, '钥匙存放位置')
  assert.deepEqual(kit.holds, [true, false])
  assert.equal(kit.commentaries.length, 1)
  assert.match(kit.commentaries[0], /记忆检索结果/)
  assert.match(kit.commentaries[0], /门口地毯底下/)
  assert.equal(kit.statuses.length, 1)
  assert.equal(kit.statuses[0].status, 'found')
})

test('waits noPunctuationGraceMs when no sentence-ending punctuation is present, and triggers early if punctuation arrives during grace', async () => {
  let judgeCount = 0
  const kit = createHarness({
    noPunctuationGraceMs: 60,
    streamJudge: async ({ onToken }) => {
      judgeCount += 1
      onToken('N', 'N')
      return 'N'
    },
  })

  // Case 1: punctuation arrives during grace window -> triggers immediately without waiting full 60ms
  kit.controller.onTurnStarted('turn-1')
  kit.controller.onClientAudio(SPEECH_FRAME)
  kit.controller.onInputTranscriptDelta({ turnId: 'turn-1', text: '今天天气真好' })
  kit.advance(50)
  kit.controller.onClientAudio(SILENT_FRAME)
  assert.equal(judgeCount, 0, 'waits during grace period when no punctuation')
  kit.controller.onInputTranscriptDelta({ turnId: 'turn-1', text: '今天天气真好。' })
  await delay(5)
  assert.equal(judgeCount, 1, 'triggers immediately once sentence-ending punctuation arrives')
  assert.deepEqual(kit.holds, [true, false])
  assert.equal(kit.commentaries.length, 0, 'N decision sends no commentary')

  // Case 2: no punctuation ever arrives -> fires after grace timer
  kit.controller.onTurnStarted('turn-2')
  kit.advance(50)
  kit.controller.onClientAudio(SPEECH_FRAME)
  kit.controller.onInputTranscriptDelta({ turnId: 'turn-2', text: '帮我看看之前聊的书' })
  kit.advance(50)
  kit.controller.onClientAudio(SILENT_FRAME)
  assert.equal(judgeCount, 1)
  await delay(80)
  assert.equal(judgeCount, 2, 'fires after grace window expires even without punctuation')
})

test('releases hold immediately if user resumes speaking or model already started speaking', async () => {
  let aborted = false
  const kit = createHarness({
    streamJudge: async ({ signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        aborted = true
        reject(new Error('aborted'))
      })
    }),
  })
  kit.controller.onTurnStarted('turn-1')
  kit.controller.onClientAudio(SPEECH_FRAME)
  kit.controller.onInputTranscriptDelta({ turnId: 'turn-1', text: '我之前买的那本书？' })
  kit.advance(50)
  kit.controller.onClientAudio(SILENT_FRAME)
  assert.deepEqual(kit.holds, [true])
  // Trailing silence audio frame must NOT falsely release hold
  kit.controller.onModelOutputActivity({ type: 'response.output_audio.delta', delta: SILENT_FRAME })
  assert.deepEqual(kit.holds, [true])
  // User starts talking again -> releases hold and aborts undecided judge
  kit.advance(20)
  kit.controller.onClientAudio(SPEECH_FRAME)
  assert.deepEqual(kit.holds, [true, false])
  assert.equal(aborted, true)
})

test('when model already spoke before decision Y, skips thinking prompt and uses non-repetitive supplement guidance', async () => {
  let releaseDecision
  const kit = createHarness({
    streamJudge: async ({ onToken }) => {
      await new Promise(resolve => { releaseDecision = resolve })
      onToken('Y', 'Y')
      onToken('\nDocuments讨论细节', 'Y\nDocuments讨论细节')
      return 'Y\nDocuments讨论细节'
    },
  })
  kit.controller.onTurnStarted('turn-6')
  kit.controller.onClientAudio(SPEECH_FRAME)
  kit.controller.onInputTranscriptDelta({ turnId: 'turn-6', text: '你还记得当时的细节吗？' })
  kit.advance(50)
  kit.controller.onClientAudio(SILENT_FRAME)
  assert.deepEqual(kit.holds, [true])

  // Model starts speaking before TTFT arrives
  kit.controller.onModelOutputActivity({ type: 'response.output_audio_transcript.delta', delta: '记得' })
  assert.deepEqual(kit.holds, [true, false])

  releaseDecision()
  await delay(15)
  // No searching commentary injected; only result commentary with supplement guidance
  assert.equal(kit.commentaries.length, 1)
  assert.doesNotMatch(kit.commentaries[0], /记忆正在搜索/)
  assert.match(kit.commentaries[0], /不要重复开头/)
})

test('passes full 15-second live context (including unflushed user fragments and assistant chime-ins) while isolating current utterance', async () => {
  let capturedPrompt = ''
  let clock = 20_000
  const frontend = {
    connectionId: 'conn-1',
    setAudioHold: () => {},
    sendCommentary: () => true,
  }
  const memorySession = {
    statusId: id => `conn-1:${id}`,
    onStatus: () => {},
    searchDelegation: async () => ({ output: { status: 'not_found', items: [] }, alive: () => true }),
  }
  const controller = new ProactiveRecallController({
    memorySession,
    streamJudge: async ({ user, onToken }) => {
      capturedPrompt = user
      onToken('N', 'N')
      return 'N'
    },
    getFrontend: () => frontend,
    getRecentMessages: () => [
      { role: 'user', content: '20秒前的旧消息不应该出现', createdAt: 1000 },
      { role: 'user', content: '10秒前的背景', createdAt: 12_000 },
    ],
    now: () => clock,
    pauseSilenceMs: 40,
    noPunctuationGraceMs: 40,
  })

  // Unflushed prior user fragment + assistant chime-in within 15s
  controller.onTurnStarted('turn-a')
  controller.onInputTranscriptDelta({ turnId: 'turn-a', text: '我想问一下之前那个笔记本电脑文件' })
  clock += 500
  controller.onModelOutputActivity({ type: 'response.output_audio_transcript.delta', response_id: 'resp-1', delta: '嗯，' })
  controller.onModelOutputActivity({ type: 'response.output_audio_transcript.delta', response_id: 'resp-1', delta: '你说。' })
  clock += 500

  // Second fragment arrives under a new turnId (not yet flushed to conversationSync)
  controller.onTurnStarted('turn-b')
  controller.onClientAudio(SPEECH_FRAME)
  controller.onInputTranscriptDelta({ turnId: 'turn-b', text: '你还记得当时的细节吗？' })
  clock += 50
  controller.onClientAudio(SILENT_FRAME)
  await delay(10)

  assert.doesNotMatch(capturedPrompt, /20秒前的旧消息/)
  assert.match(capturedPrompt, /10秒前的背景/)
  assert.match(capturedPrompt, /用户：我想问一下之前那个笔记本电脑文件/)
  assert.match(capturedPrompt, /助手：嗯，你说。/)
  const [contextPart, currentPart] = capturedPrompt.split(/用户当前这句话/)
  assert.doesNotMatch(contextPart, /你还记得当时的细节吗/)
  assert.match(currentPart, /你还记得当时的细节吗？/)
})

test('includes previously sent search queries in judge context so LLM avoids duplicate searches with the same goal', async () => {
  const capturedPrompts = []
  let callIndex = 0
  const kit = createHarness({
    streamJudge: async ({ system, user, onToken }) => {
      capturedPrompts.push({ system, user })
      callIndex += 1
      if (callIndex === 1) {
        onToken('Y', 'Y')
        onToken('\nDeepSeek V4.1 Pro历史讨论', 'Y\nDeepSeek V4.1 Pro历史讨论')
        return 'Y\nDeepSeek V4.1 Pro历史讨论'
      }
      onToken('N', 'N')
      return 'N'
    },
  })

  kit.controller.onTurnStarted('turn-1')
  kit.controller.onClientAudio(SPEECH_FRAME)
  kit.controller.onInputTranscriptDelta({ turnId: 'turn-1', text: '我们之前是不是聊过这个话题。' })
  kit.advance(50)
  kit.controller.onClientAudio(SILENT_FRAME)
  await delay(15)
  assert.equal(kit.searches.length, 1)
  assert.doesNotMatch(capturedPrompts[0].user, /已发出的记忆检索请求/)

  // Trailing fragment arrives on the same turn 1s later
  kit.advance(1000)
  kit.controller.onInputTranscriptDelta({ turnId: 'turn-1', text: '我们之前是不是聊过这个话题。还记得吗？' })
  await delay(15)

  assert.equal(capturedPrompts.length, 2)
  assert.match(capturedPrompts[1].user, /DeepSeek V4\.1 Pro历史讨论/)
  assert.equal(kit.searches.length, 1)
})

test('triggers silent mid-speech recall on comma/sentence punctuation only after >10 CJK chars (20 ASCII), without holding or saying thinking', async () => {
  let judgeCalls = 0
  const kit = createHarness({
    streamJudge: async ({ onToken }) => {
      judgeCalls += 1
      onToken('Y', 'Y')
      onToken('\n钥匙存放位置', 'Y\n钥匙存放位置')
      return 'Y\n钥匙存放位置'
    },
  })

  kit.controller.onTurnStarted('turn-mid')
  kit.controller.onClientAudio(SPEECH_FRAME)
  // 10 CJK chars + comma = weight 20 (NOT > 20) -> must NOT trigger mid-speech
  kit.controller.onInputTranscriptDelta({ turnId: 'turn-mid', text: '我之前把钥匙放客厅了，' })
  await delay(10)
  assert.equal(judgeCalls, 0)

  // 11+ CJK chars + comma = weight 24 > 20 -> triggers silent mid-speech recall while user keeps speaking!
  kit.controller.onInputTranscriptDelta({ turnId: 'turn-mid', text: '我之前是不是把钥匙放客厅了，' })
  // User keeps speaking right after comma -> must NOT abort silent mid-speech recall
  kit.advance(20)
  kit.controller.onClientAudio(SPEECH_FRAME)
  await delay(20)

  assert.equal(judgeCalls, 1)
  assert.deepEqual(kit.holds, [], 'mid-speech silent recall never holds audio while speaking')
  assert.equal(kit.searches.length, 1)
  assert.equal(kit.commentaries.length, 1, 'injects only background memory result, never searching notice')
  assert.doesNotMatch(kit.commentaries[0], /记忆正在搜索/)
  assert.match(kit.commentaries[0], /门口地毯底下/)
})

test('pause handoff: holds silently until in-flight silent search returns, debounces rapid post-pause fast ASR deltas, and keeps per-run hold ownership', async () => {
  // Case A: silent search finishes after pause -> stays held silently until result returns, then releases hold
  let releaseFastSearch
  const fastKit = createHarness({
    maxHoldMs: 500,
    streamJudge: async ({ onToken }) => {
      onToken('Y', 'Y')
      onToken('\n钥匙位置', 'Y\n钥匙位置')
      return 'Y\n钥匙位置'
    },
    searchImpl: async () => {
      await new Promise(resolve => { releaseFastSearch = resolve })
      return { output: { status: 'found', items: [{ content: '钥匙在鞋柜上' }] }, alive: () => true }
    },
  })
  fastKit.controller.onTurnStarted('turn-fast')
  fastKit.controller.onClientAudio(SPEECH_FRAME)
  fastKit.controller.onInputTranscriptDelta({ turnId: 'turn-fast', text: '我之前是不是把钥匙放客厅了，' })
  await delay(5)
  assert.deepEqual(fastKit.holds, [], 'no hold while speaking')
  fastKit.advance(50)
  fastKit.controller.onClientAudio(SILENT_FRAME)
  assert.deepEqual(fastKit.holds, [true], 'holds silently on pause while silent search is in flight')
  releaseFastSearch()
  await delay(10)
  assert.deepEqual(fastKit.holds, [true, false], 'releases hold immediately when silent result returns')
  assert.equal(fastKit.commentaries.length, 1)
  assert.match(fastKit.commentaries[0], /钥匙在鞋柜上/)

  // Case B: concurrent silent search + post-pause judge -> finishing silent search first must NOT prematurely release pause judge hold
  let releaseSilentC
  let releasePauseJudgeC
  let callNum = 0
  const bothKit = createHarness({
    maxHoldMs: 500,
    streamJudge: async ({ onToken }) => {
      callNum += 1
      if (callNum === 1) {
        onToken('Y', 'Y')
        onToken('\n钥匙位置', 'Y\n钥匙位置')
        return 'Y\n钥匙位置'
      }
      await new Promise(resolve => { releasePauseJudgeC = resolve })
      onToken('N', 'N')
      return 'N'
    },
    searchImpl: async () => {
      await new Promise(resolve => { releaseSilentC = resolve })
      return { output: { status: 'found', items: [{ content: '钥匙在门口' }] }, alive: () => true }
    },
  })
  bothKit.controller.onTurnStarted('turn-both')
  bothKit.controller.onClientAudio(SPEECH_FRAME)
  bothKit.controller.onInputTranscriptDelta({ turnId: 'turn-both', text: '我之前是不是把钥匙放客厅了，' })
  await delay(5)
  bothKit.controller.onInputTranscriptDelta({ turnId: 'turn-both', text: '我之前是不是把钥匙放客厅了，顺便问下今天天气。' })
  bothKit.advance(50)
  bothKit.controller.onClientAudio(SILENT_FRAME)
  await delay(5)
  assert.deepEqual(bothKit.holds, [true])
  releaseSilentC()
  await delay(10)
  assert.deepEqual(bothKit.holds, [true], 'hold stays active while pause judge is still running')
  releasePauseJudgeC()
  await delay(10)
  assert.deepEqual(bothKit.holds, [true, false])

  // Case C: rapid post-pause fast ASR partials debounce into a single judge call without abort storms or hold flicker
  let fastCb = null
  const judgedInputs = []
  const holdsC = []
  let clockC = 5000
  const ctrlC = new ProactiveRecallController({
    memorySession: {
      statusId: id => `c:${id}`,
      onStatus: () => {},
      searchDelegation: async () => ({ output: { status: 'not_found', items: [] }, alive: () => true }),
    },
    streamJudge: async ({ user, onToken }) => {
      judgedInputs.push(user)
      onToken('N', 'N')
      return 'N'
    },
    createFastAsr: ({ onTranscript }) => {
      fastCb = onTranscript
      return { pushAudio: () => {}, reset: () => {}, close: () => {} }
    },
    getFrontend: () => ({
      connectionId: 'c',
      setAudioHold: h => holdsC.push(h),
      sendCommentary: () => true,
    }),
    now: () => clockC,
    pauseSilenceMs: 40,
    fastAsrPauseDebounceMs: 45,
    maxHoldMs: 500,
  })
  ctrlC.onTurnStarted('turn-deb')
  ctrlC.onClientAudio(SPEECH_FRAME)
  clockC += 50
  ctrlC.onClientAudio(SILENT_FRAME)
  // Rapid trailing partials every 15ms after pause -> debounced into ONE judge!
  fastCb({ sentenceId: 's1', text: '我以前不是', sentenceEnd: false })
  await delay(15)
  fastCb({ sentenceId: 's1', text: '我以前不是很喜欢吃川菜', sentenceEnd: false })
  await delay(15)
  fastCb({ sentenceId: 's1', text: '我以前不是很喜欢吃川菜吗怎么变了', sentenceEnd: false })
  assert.equal(judgedInputs.length, 0, 'does not spam judge during rapid trailing partials')
  assert.deepEqual(holdsC, [true], 'holds smoothly during debounce')
  await delay(65)
  assert.equal(judgedInputs.length, 1, 'fires exactly once after text settles')
  assert.match(judgedInputs[0], /我以前不是很喜欢吃川菜吗怎么变了/)
  assert.deepEqual(holdsC, [true, false], 'clean single hold-release cycle')
})

test('LiveMemory respects the delegationIntercept switch', async () => {
  let routerCalls = 0
  let providerSearches = 0
  const statuses = []
  const runtime = new MemoryRuntime({
    provider: {
      loadContext: async () => [],
      search: async () => { providerSearches += 1; return [] },
      remember: async () => ({ ok: true }),
      forget: async () => ({ ok: true }),
    },
    delegationIntercept: false,
    classify: async () => { routerCalls += 1; return JSON.stringify({ action: 'search', query: '钥匙存放位置' }) },
  })
  const session = runtime.createSession({
    ownerId: 'u1',
    sessionId: 's1',
    turns: { turnGeneration: 1 },
    transcripts: { transcript: async () => '' },
    getFrontend: () => ({ capabilities: { concurrentVoicePlayback: true, nativeDelegation: true } }),
    onStatus: status => statuses.push(status),
  })

  const update = session.intercept(
    { delegationId: 'call_2', input: { objective: '查询个人记忆：钥匙放哪里了' } },
    { turnId: 'turn-4', turnGeneration: 1 },
  )
  assert.equal(update, null)
  assert.equal(routerCalls, 0)
  assert.equal(providerSearches, 0)
  assert.equal(statuses.length, 0)
  await runtime.close()
})

test('in-flight search LLM deduplicator merges same-goal searches across tool and proactive paths while allowing different goals', async () => {
  let providerSearches = 0
  let releaseFirst
  const statuses = []
  const classifyCalls = []
  const runtime = new MemoryRuntime({
    provider: {
      loadContext: async () => [],
      search: async (_ctx, query) => {
        providerSearches += 1
        if (providerSearches === 1) {
          await new Promise(resolve => { releaseFirst = resolve })
          return [{ content: '钥匙在门口鞋柜上', metadata: {} }]
        }
        return [{ content: `结果:${query}`, metadata: {} }]
      },
      remember: async () => ({ ok: true }),
      forget: async () => ({ ok: true }),
    },
    delegationIntercept: false,
    proactiveRecall: true,
    classify: async ({ user }) => {
      classifyCalls.push(user)
      if (user.includes('咖啡偏好')) return 'N'
      return '1'
    },
  })
  const session = runtime.createSession({
    ownerId: 'u1',
    sessionId: 's1',
    turns: { turnGeneration: 1 },
    transcripts: { transcript: async () => '' },
    getFrontend: () => ({ connectionId: 'conn-1', capabilities: { concurrentVoicePlayback: true, nativeDelegation: true } }),
    onStatus: status => statuses.push(status),
  })

  // 1) Proactive search starts first and stays in flight
  const proactivePending = session.searchDelegation('用户之前把钥匙放哪里了', { turnId: 'turn-1', callId: 'proactive:1' })
  // 2) Tool search arrives with same goal -> LLM matches #1 -> reuses result without calling provider.search again or emitting duplicate card
  const toolSameGoal = session.handleTool(
    { action: 'search', query: '钥匙存放位置' },
    { turnId: 'turn-1', callId: 'call_1' },
  )
  // 3) Another proactive search arrives with a different goal -> LLM returns N -> runs independently
  const differentGoal = await session.searchDelegation('用户的咖啡偏好', { turnId: 'turn-2', callId: 'proactive:2' })
  assert.equal(differentGoal.deduped, undefined)
  assert.equal(differentGoal.output.items[0].content, '结果:用户的咖啡偏好')

  releaseFirst()
  const [proactiveRes, toolRes] = await Promise.all([proactivePending, toolSameGoal])
  assert.equal(providerSearches, 2, 'only 2 real searches (keys + coffee), tool duplicate was merged')
  assert.equal(proactiveRes.output.items[0].content, '钥匙在门口鞋柜上')
  assert.equal(toolRes.items[0].content, '钥匙在门口鞋柜上')
  assert.deepEqual(
    statuses.map(s => ({ id: s.id, status: s.status })),
    [
      { id: 'conn-1:proactive:1', status: 'searching' },
      { id: 'conn-1:proactive:2', status: 'searching' },
    ],
    'emits searching status for real searches only, never for deduped tool call',
  )
  assert.equal(classifyCalls.length, 2)

  // 4) Reverse direction: tool search in flight + proactive same-goal arrives -> proactive is deduped
  let releaseTool
  runtime.provider.search = async () => {
    providerSearches += 1
    await new Promise(resolve => { releaseTool = resolve })
    return [{ content: '偏好美式咖啡', metadata: {} }]
  }
  const toolPending = session.handleTool(
    { action: 'search', query: '咖啡习惯' },
    { turnId: 'turn-3', callId: 'call_2' },
  )
  const proactiveDup = await session.searchDelegation('我平时喜欢喝什么咖啡', { turnId: 'turn-3', callId: 'proactive:3' })
  assert.equal(proactiveDup.deduped, true)
  releaseTool()
  const toolDone = await toolPending
  assert.equal(toolDone.items[0].content, '偏好美式咖啡')
  assert.equal(providerSearches, 3, 'proactive duplicate did not trigger a 4th search')
  assert.deepEqual(
    statuses.slice(2).map(s => ({ id: s.id, status: s.status })),
    [
      { id: 'conn-1:call_2', status: 'searching' },
      { id: 'conn-1:call_2', status: 'found' },
    ],
    'tool search emits searching first and updates the exact same card id to found on completion',
  )

  await runtime.close()
})

test('fast streaming ASR sidecar drives mid-speech punctuation recall while keeping earlier Live transcripts as 15s context', async () => {
  const capturedPrompts = []
  let fastTranscriptCallback = null
  const pushedAudio = []
  let clock = 20_000
  const frontend = {
    connectionId: 'conn-1',
    setAudioHold: () => {},
    sendCommentary: () => true,
  }
  const searches = []
  const memorySession = {
    statusId: id => `conn-1:${id}`,
    onStatus: () => {},
    searchDelegation: async query => {
      searches.push(query)
      return { output: { status: 'found', items: [{ content: '钥匙在门口' }] }, alive: () => true }
    },
  }
  const controller = new ProactiveRecallController({
    memorySession,
    streamJudge: async ({ user, onToken }) => {
      capturedPrompts.push(user)
      onToken('Y', 'Y')
      onToken('\n客厅钥匙位置', 'Y\n客厅钥匙位置')
      return 'Y\n客厅钥匙位置'
    },
    createFastAsr: ({ onTranscript }) => {
      fastTranscriptCallback = onTranscript
      return {
        pushAudio: (b64, meta) => pushedAudio.push({ b64, meta }),
        reset: () => {},
        close: () => {},
      }
    },
    getFrontend: () => frontend,
    getRecentMessages: () => [{ role: 'assistant', content: '你刚才说家里很乱', createdAt: 15_000 }],
    now: () => clock,
    pauseSilenceMs: 40,
    noPunctuationGraceMs: 40,
  })

  // Earlier Live transcript arrives as background context
  controller.onInputTranscriptDelta({ turnId: 'turn-prev', text: '我刚回到家' })
  clock += 1000
  controller.onTurnStarted('turn-now')
  controller.onClientAudio(SPEECH_FRAME)
  assert.equal(pushedAudio.length, 1)
  assert.equal(pushedAudio[0].meta.hasSpeech, true)

  // Fast ASR streams mid-speech clause with punctuation + 1 trailing syllable -> extracts clean clause up to punctuation
  fastTranscriptCallback({ sentenceId: '1', text: '我之前是不是把钥匙放在客厅里了？今', sentenceEnd: false })
  await delay(15)
  assert.equal(capturedPrompts.length, 1)
  assert.match(capturedPrompts[0], /用户：我刚回到家/)
  assert.match(capturedPrompts[0], /助手：你刚才说家里很乱/)
  assert.match(capturedPrompts[0], /用户当前这句话[\s\S]*我之前是不是把钥匙放在客厅里了？$/)
  assert.deepEqual(searches, ['客厅钥匙位置'])

  // Delayed Live ASR arrives later for the same turn -> must NOT re-trigger judge
  controller.onInputTranscriptDelta({ turnId: 'turn-now', text: '我之前是不是把钥匙放在客厅里了？' })
  await delay(15)
  assert.equal(capturedPrompts.length, 1)

  // Homophone tweak on same mid-speech clause -> net weight growth is 0, must NOT re-trigger
  fastTranscriptCallback({ sentenceId: '1', text: '我之前是不是把钥匙放在客厅里啦？今', sentenceEnd: false })
  await delay(15)
  assert.equal(capturedPrompts.length, 1)

  // User pauses and 3.5s later paraformer sends a late sentence_end with only +1 char / punctuation -> filtered out!
  clock += 50
  controller.onClientAudio(SILENT_FRAME)
  clock += 3500
  fastTranscriptCallback({ sentenceId: '1', text: '我之前是不是把钥匙放在客厅里了呢。', sentenceEnd: true })
  await delay(15)
  assert.equal(capturedPrompts.length, 1, 'late sentence_end with minimal text growth is ignored')
})

test('qwen-live-protocol supports unsolicited commentaryAppend and setAudioHold', () => {
  const protocol = createQwenLiveProtocol({})
  assert.deepEqual(protocol.commentaryAppend('【记忆检索结果】测试'), {
    type: 'session.commentary.append',
    content: '【记忆检索结果】测试',
  })
  protocol.setAudioHold(true)
  assert.equal(protocol.audioAppend(SILENT_FRAME), null)
  protocol.setAudioHold(false)
  assert.deepEqual(protocol.audioAppend(SILENT_FRAME), {
    type: 'session.input_audio.append',
    audio: SILENT_FRAME,
  })
})

test('createOpenAiCompatibleStreamCall streams SSE tokens and supports early abort on first token', async () => {
  const encoder = new TextEncoder()
  const chunks = [
    'data: {"choices":[{"delta":{"content":"N"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"\\nextra"}}]}\n\n',
    'data: [DONE]\n\n',
  ]
  const seen = []
  const streamCall = createOpenAiCompatibleStreamCall({
    baseUrl: 'https://example.test/v1',
    apiKey: 'test-key',
    model: 'qwen3.7-flash',
    fetchImpl: async () => new Response(new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
        controller.close()
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } }),
  })
  const result = await streamCall({
    system: 'sys',
    user: 'hi',
    onToken: delta => {
      seen.push(delta)
      return false
    },
  })
  assert.deepEqual(seen, ['N'])
  assert.equal(result, 'N')
})

test('dashscope-live keeps agent_memory frontend tool when proactive recall is enabled on qwen-audio-4-live', t => {
  const previous = {
    audioProvider: config.audioProvider,
    realtimeModel: config.realtimeModel,
    realtimeModelCatalogs: config.realtimeModelCatalogs,
    agentMemoryProactiveRecall: config.agentMemoryProactiveRecall,
  }
  Object.assign(config, {
    audioProvider: 'dashscope',
    realtimeModel: 'qwen-audio-4-live',
    realtimeModelCatalogs: BUILTIN_REALTIME_MODEL_CATALOGS,
    agentMemoryProactiveRecall: true,
  })
  t.after(() => Object.assign(config, previous))

  const session = dashscopeLiveProvider.buildSession({
    agentContext: {
      agentMemory: [{ content: '偏好靠窗' }],
      frontend: {
        tools: [{
          type: 'function',
          function: {
            name: 'agent_memory',
            description: 'orig',
            parameters: {
              type: 'object',
              properties: {
                action: { type: 'string', enum: ['search', 'remember', 'forget', 'confirm', 'cancel', 'skip'] },
                query: { type: 'string' },
                content: { type: 'string' },
              },
              required: ['action'],
            },
          },
        }],
      },
    },
  })
  assert.deepEqual(session.tools.map(tool => tool.name), ['agent_memory'])
})
