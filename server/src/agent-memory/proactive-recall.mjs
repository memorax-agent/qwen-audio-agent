import { memoryStatus, receipt } from './feedback.mjs'

const SENTENCE_END = /[。？！?!]["”’）)]*$/u
const CLAUSE_END = /[。？！?!，,；;]["”’）)]*$/u
const PURE_BACKCHANNEL = /^(?:喂+|你好|在吗|在不在|嗯+|哦+|噢+|啊+|好[的呀啦呢]?|对+的?|是的|没错|确认了?|可以|行|ok|okay|谢谢|多谢|拜拜|再见|没事|没啥|算了)[。？！?!，,\s]*$/iu

const STRIP_PUNCT_AND_SPACE = /[\s，,。？！?!：:；;、"'“”‘’（）()\[\]【】\-—…·.~]+/gu

export const PROACTIVE_JUDGE_SYSTEM = [
  '你是语音助手的实时记忆检索判断器。只在用户询问个人长期记忆时输出 Y：包括用户私人信息、个人偏好习惯、熟人关系、私下日程约定、私人物品存放位置，或明确回忆双方此前聊过的私人经历/历史讨论。',
  '注意：“用户当前这句话”本身可能是完整表达被停顿或助手插话切分后的片段，请务必结合“最近15秒对话上下文”和“已发出的记忆检索请求”理解完整意图，再判断是否需要检索个人记忆以及如何改写检索词。',
  '以下情况一律输出 N：1）询问公开外部世界事实、最新资讯、新闻、产品或模型发布时间、百科常识、天气行情——哪怕句子里用了“他/它/这个/那个”指代刚刚聊到的公开产品或新闻；2）普通闲聊、简短确认或附和；3）让助手记住/更新/删除新信息；4）要求执行外部任务（上网查资料/查本地文件/写代码/设闹钟）；5）“已发出的记忆检索请求”中已经发过目的/主题相同的检索（例如用户只是补了一句追问尾句如“还记得吗”“对吧”，或换个说法重复问同一件事且无需查新的维度）——此时绝不重复发送目的相同的检索请求。',
  '严格按以下两行输出，不要任何解释、标点前缀或代码块：',
  '第1行：只输出单个大写字母 Y（需要查个人记忆）或 N（不需要查个人记忆）。',
  '第2行：仅当第1行是 Y 时输出1句简洁的中文检索词（结合最近15秒上下文补全碎片或指代）；当第1行是 N 时不要输出第2行。',
].join('\n')

export function pcm16Base64Rms(base64) {
  if (typeof base64 !== 'string' || !base64) return 0
  const bytes = Buffer.from(base64, 'base64')
  const samples = bytes.length >> 1
  if (!samples) return 0
  let energy = 0
  for (let index = 0; index < samples; index++) {
    const sample = bytes.readInt16LE(index * 2)
    energy += sample * sample
  }
  return Math.sqrt(energy / samples)
}

export function endsWithSentencePunctuation(text) {
  return SENTENCE_END.test(String(text || '').trim())
}

export function endsWithClausePunctuation(text) {
  return CLAUSE_END.test(String(text || '').trim())
}

export function clauseUpToPunctuation(text) {
  const trimmed = String(text || '').trim()
  if (!trimmed) return ''
  let lastEnd = -1
  const re = /[。？！?!，,；;]["”’）)]*/gu
  let match
  while ((match = re.exec(trimmed)) !== null) {
    lastEnd = match.index + match[0].length
  }
  return lastEnd > 0 ? trimmed.slice(0, lastEnd).trim() : ''
}

export function weightedTextLength(text) {
  const cleaned = String(text || '').replace(STRIP_PUNCT_AND_SPACE, '')
  let weight = 0
  for (const ch of cleaned) {
    weight += ch.codePointAt(0) <= 0x7f ? 1 : 2
  }
  return weight
}

export function parseDecisionChar(text) {
  const match = /^\s*([YNyn])/.exec(String(text || ''))
  return match ? match[1].toUpperCase() : null
}

export function extractRewrittenQuery(streamText, fallbackText) {
  const lines = String(streamText || '')
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(Boolean)
  if (lines.length >= 2) {
    const candidate = lines.slice(1).join(' ').replace(/^(?:query|检索词)[:：]\s*/iu, '').trim()
    if (candidate) return candidate
  }
  if (lines.length === 1) {
    const inline = lines[0].replace(/^[YNyn][\s,，:：-]+/u, '').trim()
    if (inline && inline.length > 1) return inline
  }
  return String(fallbackText || '').trim().replace(/[。？！?!]+$/u, '')
}

function formatRecentWindow(entries = [], fallbackMessages = [], { now, windowMs, excludeTurnIds = [], excludeText }) {
  const cutoff = now - windowMs
  const excluded = new Set(excludeTurnIds.filter(Boolean))
  const lines = []
  const seen = new Set()
  const push = (role, content) => {
    const clean = String(content || '').replace(/\s+/g, ' ').trim().slice(0, 200)
    if (!clean) return
    const key = `${role}:${clean}`
    if (seen.has(key)) return
    seen.add(key)
    lines.push(`${role === 'assistant' ? '助手' : '用户'}：${clean}`)
  }

  const live = entries
    .filter(entry => entry.updatedAt >= cutoff)
    .filter(entry => !(entry.role === 'user' && entry.turnId && excluded.has(entry.turnId)))
    .sort((a, b) => a.startedAt - b.startedAt)

  if (Array.isArray(fallbackMessages)) {
    for (const message of fallbackMessages) {
      const ts = Number(message?.createdAt)
      if (Number.isFinite(ts) && ts < cutoff) continue
      if (message?.role === 'user' && message?.turnId && excluded.has(message.turnId)) continue
      const content = String(message?.content || '').trim()
      if (message?.role === 'user' && excludeText && content === excludeText) continue
      push(message?.role === 'assistant' ? 'assistant' : 'user', content)
    }
  }
  for (const entry of live) {
    if (entry.role === 'user' && excludeText && entry.text.trim() === excludeText) continue
    push(entry.role, entry.text)
  }
  return lines.join('\n')
}

function formatRecentSearches(searches = [], { now, windowMs }) {
  const cutoff = now - windowMs
  const lines = []
  for (const item of searches) {
    const query = String(item?.query || '').trim()
    if (!query || item.at < cutoff) continue
    const agoSec = Math.max(0, Math.round((now - item.at) / 1000))
    const ageLabel = agoSec <= 1 ? '刚刚' : `${agoSec}秒前`
    const stateLabel = item.status === 'searching'
      ? '检索中'
      : item.status === 'not_found'
        ? '未查到'
        : item.status === 'found' || item.status === 'candidates'
          ? '已返回'
          : ''
    lines.push(`- [${ageLabel}${stateLabel ? ` · ${stateLabel}` : ''}] ${query}`)
  }
  return lines.join('\n')
}

export class ProactiveRecallController {
  constructor({
    memorySession,
    streamJudge,
    createFastAsr = null,
    getFrontend,
    getRecentMessages = () => [],
    isEnabled = () => true,
    logger = null,
    now = () => Date.now(),
    speechRmsThreshold = 300,
    pauseSilenceMs = 160,
    noPunctuationGraceMs = 100,
    fastAsrPauseDebounceMs = 180,
    maxHoldMs = 2500,
    contextWindowMs = 15_000,
    searchHistoryWindowMs = 120_000,
    midSpeechMinWeight = 20,
    midSpeechDeltaMinWeight = 12,
    lateSentenceEndTimeoutMs = 1500,
    lateSentenceEndMinGrowthWeight = 6,
    minChars = 3,
  }) {
    Object.assign(this, {
      memorySession,
      streamJudge,
      getFrontend,
      getRecentMessages,
      isEnabled,
      logger,
      now,
      speechRmsThreshold,
      pauseSilenceMs,
      noPunctuationGraceMs,
      fastAsrPauseDebounceMs,
      maxHoldMs,
      contextWindowMs,
      searchHistoryWindowMs,
      midSpeechMinWeight,
      midSpeechDeltaMinWeight,
      lateSentenceEndTimeoutMs,
      lateSentenceEndMinGrowthWeight,
      minChars,
    })
    this.userSpeaking = false
    this.lastSpeechAt = 0
    this.pausedAt = 0
    this.currentTurnId = ''
    this.fastSentenceId = ''
    this.currentText = ''
    this.judgedText = ''
    this.lastMidClause = ''
    this.holding = false
    this.holdStartedAt = 0
    this.holdReasons = new Set()
    this.modelSpokeSincePause = false
    this.graceTimer = null
    this.holdTimer = null
    this.activeJudge = null
    this.activeSilentRuns = new Set()
    this.runSeq = 0
    this.recentEntries = []
    this.recentSearches = []
    this.closed = false
    this.fastAsr = typeof createFastAsr === 'function'
      ? createFastAsr({
          onTranscript: payload => this.onFastTranscript(payload),
          logger: this.logger,
        })
      : null
  }

  active() {
    if (this.closed || !this.streamJudge || !this.memorySession) return false
    if (!this.isEnabled()) return false
    const frontend = this.getFrontend?.()
    return Boolean(frontend && typeof frontend.sendCommentary === 'function' && typeof frontend.setAudioHold === 'function')
  }

  onClientAudio(base64Pcm) {
    if (!this.active()) return
    const t = this.now()
    const rms = pcm16Base64Rms(base64Pcm)
    const hasSpeech = rms >= this.speechRmsThreshold
    this.fastAsr?.pushAudio(base64Pcm, { hasSpeech })
    if (hasSpeech) {
      this.userSpeaking = true
      this.lastSpeechAt = t
      this.pausedAt = 0
      this.modelSpokeSincePause = false
      this.#clearGraceTimer()
      if (this.holding) this.#forceReleaseHold('user_resumed')
      else this.holdReasons.clear()
      if (this.activeJudge && !this.activeJudge.decided && !this.activeJudge.silent) {
        this.activeJudge.controller.abort()
        this.activeJudge = null
      }
      return
    }
    if (this.userSpeaking && t - this.lastSpeechAt >= this.pauseSilenceMs) {
      this.userSpeaking = false
      this.pausedAt = t
      this.modelSpokeSincePause = false
      this.#scheduleAfterPause()
    }
  }

  onTurnStarted(turnId) {
    if (turnId && turnId !== this.currentTurnId) {
      this.currentTurnId = turnId
      if (!this.fastAsr) {
        this.currentText = ''
        this.judgedText = ''
        this.lastMidClause = ''
      }
      this.modelSpokeSincePause = false
      this.#clearGraceTimer()
    }
  }

  onFastTranscript({ sentenceId = '', text = '', sentenceEnd = false } = {}) {
    if (!this.active()) return
    const clean = String(text || '').trim()
    if (!clean) return
    const key = sentenceId ? `fast:${sentenceId}` : 'fast:live'
    if (sentenceId && sentenceId !== this.fastSentenceId) {
      this.fastSentenceId = sentenceId
      this.judgedText = ''
      this.lastMidClause = ''
    }
    this.currentText = clean
    const t = this.now()
    this.#recordUserFragment(key, clean, t)

    const isPaused = !this.userSpeaking && (
      (this.pausedAt > 0 && t - this.pausedAt <= 1500)
      || (this.lastSpeechAt > 0 && t - this.lastSpeechAt >= this.pauseSilenceMs)
    )
    if (!isPaused && !sentenceEnd) {
      const clause = clauseUpToPunctuation(clean)
      if (clause && clause !== this.lastMidClause && this.#shouldTriggerMidSpeech(clause)) {
        this.lastMidClause = clause
        void this.#startJudge('fast_asr_mid_punct', { silent: true, utteranceOverride: clause })
      }
      return
    }
    if (clean === this.judgedText || this.#isStaleFinalization(clean, t)) {
      this.#clearHoldReason('pause_debounce', 'pause_text_unchanged')
      return
    }
    if (sentenceEnd) {
      this.#clearGraceTimer()
      void this.#startJudge('fast_asr_sentence_end')
      return
    }
    // Post-pause partial from fast ASR: debounce instead of firing & aborting on every 150ms delta.
    if (!this.modelSpokeSincePause) {
      this.#addHold('pause_debounce')
    }
    this.#armGraceTimer(this.fastAsrPauseDebounceMs, 'fast_asr_pause_debounced')
  }

  #isStaleFinalization(text, now) {
    if (!this.judgedText) return false
    const netGrowth = weightedTextLength(text) - weightedTextLength(this.judgedText)
    // Pure punctuation or homophone revision with zero new word weight never warrants re-judging.
    if (netGrowth <= 0) return true
    const pauseElapsedMs = this.pausedAt
      ? Math.max(0, now - this.pausedAt)
      : (this.lastSpeechAt ? Math.max(0, now - this.lastSpeechAt) : 0)
    return pauseElapsedMs >= this.lateSentenceEndTimeoutMs
      && netGrowth < this.lateSentenceEndMinGrowthWeight
  }

  onInputTranscriptDelta({ turnId, text }) {
    if (!this.active()) return
    const clean = String(text || '').trim()
    if (!clean) return
    const t = this.now()
    if (turnId && turnId !== this.currentTurnId) {
      this.currentTurnId = turnId
      if (!this.fastAsr) {
        this.judgedText = ''
        this.lastMidClause = ''
      }
    }
    this.#recordUserFragment(this.currentTurnId, clean, t)
    // When sidecar fast ASR is active, Live's delayed transcript only enriches
    // earlier 15-second context and does not overwrite or re-trigger the current query.
    if (this.fastAsr) return

    this.currentText = clean
    if (this.currentText === this.judgedText) return

    const isPaused = !this.userSpeaking && (
      (this.pausedAt > 0 && t - this.pausedAt <= 1500)
      || (this.lastSpeechAt > 0 && t - this.lastSpeechAt >= this.pauseSilenceMs)
    )
    if (!isPaused) {
      const clause = clauseUpToPunctuation(this.currentText)
      if (clause && clause !== this.lastMidClause && this.#shouldTriggerMidSpeech(clause)) {
        this.lastMidClause = clause
        void this.#startJudge('mid_speech_punct', { silent: true, utteranceOverride: clause })
      }
      return
    }
    if (endsWithSentencePunctuation(this.currentText)) {
      this.#clearGraceTimer()
      void this.#startJudge('delta_punct_after_pause')
    } else if (!this.graceTimer) {
      this.#armGraceTimer()
    }
  }

  #shouldTriggerMidSpeech(text) {
    if (!endsWithClausePunctuation(text)) return false
    const weight = weightedTextLength(text)
    if (weight <= this.midSpeechMinWeight) return false
    if (!this.judgedText) return true
    const netGrowth = weight - weightedTextLength(this.judgedText)
    if (endsWithSentencePunctuation(text)) {
      return netGrowth >= 4
    }
    return netGrowth >= this.midSpeechDeltaMinWeight
  }

  onModelOutputActivity(event = null) {
    if (event?.type === 'response.output_audio_transcript.delta' && typeof event.delta === 'string' && event.delta) {
      this.#recordAssistantDelta(event.response_id || '', event.delta, this.now())
    }
    if (event && (event.type === 'response.output_audio.delta' || event.type === 'response.audio.delta')) {
      if (pcm16Base64Rms(event.delta) < 100) return
    }
    if (this.pausedAt > 0 || this.holding) {
      this.modelSpokeSincePause = true
    }
    if (this.holding) {
      this.#forceReleaseHold('model_spoke')
    }
  }

  #pruneRecentEntries(now) {
    const cutoff = now - this.contextWindowMs
    while (this.recentEntries.length && this.recentEntries[0].updatedAt < cutoff) {
      this.recentEntries.shift()
    }
    if (this.recentEntries.length > 32) {
      this.recentEntries.splice(0, this.recentEntries.length - 32)
    }
  }

  #recordUserFragment(turnId, text, now) {
    this.#pruneRecentEntries(now)
    const key = turnId || `user:${now}`
    const existing = this.recentEntries.findLast(entry => entry.role === 'user' && entry.turnId === key)
    if (existing) {
      existing.text = text
      existing.updatedAt = now
      return
    }
    this.recentEntries.push({ role: 'user', turnId: key, text, startedAt: now, updatedAt: now })
  }

  #recordAssistantDelta(responseId, delta, now) {
    this.#pruneRecentEntries(now)
    const key = responseId || `assistant:${now}`
    const existing = this.recentEntries.findLast(entry => entry.role === 'assistant' && entry.responseId === key)
    if (existing) {
      existing.text += delta
      existing.updatedAt = now
      return
    }
    this.recentEntries.push({ role: 'assistant', responseId: key, text: delta, startedAt: now, updatedAt: now })
  }

  #recordSentSearch(query, turnId, now) {
    const cutoff = now - this.searchHistoryWindowMs
    while (this.recentSearches.length && this.recentSearches[0].at < cutoff) {
      this.recentSearches.shift()
    }
    const entry = { query, turnId, at: now, status: 'searching' }
    this.recentSearches.push(entry)
    if (this.recentSearches.length > 10) {
      this.recentSearches.splice(0, this.recentSearches.length - 10)
    }
    return entry
  }

  resetConnection() {
    this.#clearGraceTimer()
    this.#forceReleaseHold('disconnect')
    this.fastAsr?.reset()
    if (this.activeJudge) {
      this.activeJudge.controller.abort()
      this.activeJudge = null
    }
    this.activeSilentRuns.clear()
    this.userSpeaking = false
    this.lastSpeechAt = 0
    this.pausedAt = 0
    this.currentTurnId = ''
    this.fastSentenceId = ''
    this.currentText = ''
    this.judgedText = ''
    this.lastMidClause = ''
    this.modelSpokeSincePause = false
  }

  close() {
    this.closed = true
    this.fastAsr?.close()
    this.resetConnection()
  }

  #scheduleAfterPause() {
    if (!this.modelSpokeSincePause) {
      for (const token of this.activeSilentRuns) {
        this.#addHold(token)
      }
    }
    if (this.currentText && this.currentText !== this.judgedText) {
      if (endsWithSentencePunctuation(this.currentText)) {
        this.#clearGraceTimer()
        void this.#startJudge('pause_punct')
        return
      }
      if (this.fastAsr && !this.modelSpokeSincePause) {
        this.#addHold('pause_debounce')
      }
      this.#armGraceTimer(
        this.fastAsr ? this.fastAsrPauseDebounceMs : this.noPunctuationGraceMs,
        this.fastAsr ? 'fast_asr_pause_debounced' : 'pause_grace_timeout',
      )
      return
    }
    this.#armGraceTimer()
  }

  #armGraceTimer(delayMs = this.noPunctuationGraceMs, trigger = 'pause_grace_timeout') {
    this.#clearGraceTimer()
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null
      if (this.closed || this.userSpeaking) return
      if (!this.currentText || this.currentText === this.judgedText) {
        this.#clearHoldReason('pause_debounce', 'pause_debounce_empty')
        return
      }
      void this.#startJudge(trigger)
    }, delayMs)
    this.graceTimer.unref?.()
  }

  #clearGraceTimer() {
    if (!this.graceTimer) return
    clearTimeout(this.graceTimer)
    this.graceTimer = null
  }

  #addHold(reason) {
    if (this.userSpeaking || this.modelSpokeSincePause) return
    this.holdReasons.add(reason)
    this.#holdAudio()
  }

  #clearHoldReason(reason, releaseLogReason) {
    if (!this.holdReasons.delete(reason)) return
    if (this.holding && this.holdReasons.size === 0) {
      this.#releaseHold(releaseLogReason)
    }
  }

  #forceReleaseHold(reason) {
    this.holdReasons.clear()
    this.#releaseHold(reason)
  }

  #holdAudio() {
    if (this.holding) return
    const frontend = this.getFrontend?.()
    if (!frontend) return
    this.holding = true
    this.holdStartedAt = this.now()
    frontend.setAudioHold(true)
    clearTimeout(this.holdTimer)
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null
      this.#forceReleaseHold('max_hold_timeout')
    }, this.maxHoldMs)
    this.holdTimer.unref?.()
  }

  #releaseHold(reason) {
    clearTimeout(this.holdTimer)
    this.holdTimer = null
    if (!this.holding) return
    const heldMs = Math.max(0, this.now() - this.holdStartedAt)
    this.holding = false
    this.getFrontend?.()?.setAudioHold(false)
    this.logger?.info('agent_memory.proactive.hold_released', {
      reason,
      heldMs,
      turnId: this.currentTurnId || undefined,
    })
  }

  async #startJudge(trigger, { silent = false, utteranceOverride = '' } = {}) {
    if (!this.active()) return
    const utterance = String(utteranceOverride || this.currentText || '').trim()
    const stripped = utterance.replace(/[。？！?!，,\s]+/gu, '')
    if (stripped.length < this.minChars || PURE_BACKCHANNEL.test(utterance)) {
      this.judgedText = utterance
      if (!silent) this.#clearHoldReason('pause_debounce', 'pause_backchannel')
      return
    }
    const turnId = this.currentTurnId || `proactive-${this.now()}`
    this.judgedText = utterance
    const runId = ++this.runSeq
    const runToken = `${silent ? 'silent' : 'pause'}:${runId}`
    if (!silent && this.activeJudge && !this.activeJudge.decided && !this.activeJudge.silent) {
      this.activeJudge.controller.abort()
    }
    const controller = new AbortController()
    const judgeState = {
      runId,
      runToken,
      controller,
      silent,
      decided: false,
      decision: null,
    }
    if (!silent || !this.activeJudge || this.activeJudge.decided) {
      this.activeJudge = judgeState
    }

    const startedAt = this.now()
    const pauseElapsedMs = this.pausedAt ? Math.max(0, startedAt - this.pausedAt) : 0
    if (silent) {
      this.activeSilentRuns.add(runToken)
    } else if (!this.modelSpokeSincePause) {
      // Atomic handoff from pause_debounce to this specific run's hold token
      this.#addHold(runToken)
      this.holdReasons.delete('pause_debounce')
    } else {
      this.holdReasons.delete('pause_debounce')
    }
    this.logger?.info('agent_memory.proactive.judge_started', {
      trigger,
      silent,
      turnId,
      textLen: utterance.length,
      weightedLen: weightedTextLength(utterance),
      hasPunctuation: endsWithClausePunctuation(utterance),
      pauseElapsedMs,
      holding: this.holding,
    })

    const recent = formatRecentWindow(this.recentEntries, this.getRecentMessages(), {
      now: startedAt,
      windowMs: this.contextWindowMs,
      excludeTurnIds: [this.currentTurnId, this.fastSentenceId ? `fast:${this.fastSentenceId}` : ''],
      excludeText: utterance,
    })
    const sessionSearches = typeof this.memorySession?.recentSearches === 'function'
      ? this.memorySession.recentSearches({ now: startedAt, windowMs: this.searchHistoryWindowMs })
      : this.recentSearches
    const recentSearches = formatRecentSearches(sessionSearches, {
      now: startedAt,
      windowMs: this.searchHistoryWindowMs,
    })
    const promptParts = []
    if (recent) promptParts.push(`最近15秒对话上下文：\n${recent}`)
    if (recentSearches) promptParts.push(`已发出的记忆检索请求（不要重复发起目的相同的检索）：\n${recentSearches}`)
    promptParts.push(
      promptParts.length
        ? `用户当前这句话（可能是被停顿或插话切分后的片段，请结合上文判断）：\n${utterance}`
        : `用户当前这句话：\n${utterance}`,
    )
    const userPrompt = promptParts.join('\n\n')

    const finishRunHold = releaseReason => {
      this.activeSilentRuns.delete(runToken)
      this.#clearHoldReason(runToken, releaseReason)
    }

    let streamedText = ''
    try {
      streamedText = await this.streamJudge({
        system: PROACTIVE_JUDGE_SYSTEM,
        user: userPrompt,
        signal: controller.signal,
        onToken: (_delta, accumulated) => {
          if (judgeState.decided) return true
          const decision = parseDecisionChar(accumulated)
          if (!decision) return true
          judgeState.decided = true
          judgeState.decision = decision
          const ttftMs = Math.max(0, this.now() - startedAt)
          this.logger?.info('agent_memory.proactive.decision', {
            turnId,
            silent,
            decision,
            ttftMs,
            wasHolding: this.holding,
            modelSpoke: this.modelSpokeSincePause,
          })
          if (decision === 'N') {
            finishRunHold(silent ? 'silent_decision_no' : 'decision_no')
            return false
          }
          // Decision === 'Y': stay silently held (if paused) until search result returns!
          // Never inject a progress/thinking commentary that the Live model might read aloud.
          return true
        },
      })
    } catch (error) {
      if (controller.signal.aborted) {
        if (!judgeState.decided && this.judgedText === utterance) {
          this.judgedText = ''
        }
        this.logger?.info('agent_memory.proactive.judge_aborted', {
          turnId,
          silent,
          decided: judgeState.decided,
          elapsedMs: Math.max(0, this.now() - startedAt),
        })
      } else {
        this.logger?.warn('agent_memory.proactive.judge_failed', {
          turnId,
          silent,
          error: error?.message || String(error),
        })
      }
      finishRunHold(controller.signal.aborted ? 'judge_aborted' : 'judge_failed')
      if (this.activeJudge === judgeState) this.activeJudge = null
      return
    } finally {
      if (!judgeState.decided) {
        finishRunHold('judge_undecided')
      }
    }

    if (this.closed || controller.signal.aborted || (!silent && runId !== this.runSeq)) {
      finishRunHold('judge_cancelled')
      return
    }
    const decision = judgeState.decision || parseDecisionChar(streamedText)
    if (decision !== 'Y') {
      finishRunHold(silent ? 'silent_decision_no' : 'decision_no')
      if (this.activeJudge === judgeState) this.activeJudge = null
      return
    }

    const query = extractRewrittenQuery(streamedText, utterance)
    const streamMs = Math.max(0, this.now() - startedAt)
    this.logger?.info('agent_memory.proactive.query_ready', {
      turnId,
      silent,
      query,
      streamMs,
    })

    const callId = `proactive:${runId}`
    const searchStartedAt = this.now()
    const tracksLocally = typeof this.memorySession?.recentSearches !== 'function'
    const searchRecord = tracksLocally ? this.#recordSentSearch(query, turnId, searchStartedAt) : null
    let searchResult
    try {
      searchResult = await this.memorySession.searchDelegation(query, {
        turnId,
        callId,
        source: 'proactive',
      })
    } catch (error) {
      finishRunHold('search_failed')
      throw error
    }
    const { output, alive, deduped, reusedQuery } = searchResult
    if (searchRecord) searchRecord.status = output?.status || 'completed'
    if (this.activeJudge === judgeState) this.activeJudge = null
    if (this.closed || !alive() || output.status === 'cancelled') {
      finishRunHold('search_cancelled')
      return
    }
    if (deduped) {
      this.logger?.info('agent_memory.proactive.search_deduped', {
        turnId,
        silent,
        query,
        reusedQuery: reusedQuery || null,
      })
      finishRunHold('search_deduped')
      return
    }

    const searchMs = Math.max(0, this.now() - searchStartedAt)
    const totalMs = Math.max(0, this.now() - startedAt)
    const content = receipt(output)
    const status = memoryStatus(output, turnId, {
      id: this.memorySession.statusId(callId),
      action: 'search',
      params: { query },
      result: content,
      durationMs: searchMs,
    })
    if (status) this.memorySession.onStatus(status)

    const heldForThisRun = this.holdReasons.has(runToken)
    const guidance = silent && this.userSpeaking
      ? '用户仍在继续发言，请先保持安静、不要打断用户也不要提前开口；把上述记忆作为背景参考，等用户说完后再直接结合这些证据自然回答。'
      : heldForThisRun || !this.modelSpokeSincePause
        ? '请直接根据上述记忆结果回答用户刚才的问题；若明确显示没有相关记录，请简短如实说明，不要编造。'
        : '如果你刚才已经先开口回复了部分内容，请只自然补充或更正新查到的关键细节，不要重复开头或已说过的话；若尚未作答则直接回答，没有相关记录就简短如实说明。'
    const commentary = `【记忆检索结果】\n${content}\n${guidance}`
    const sent = this.getFrontend?.()?.sendCommentary(commentary) === true
    finishRunHold('result_ready')
    this.logger?.info('agent_memory.proactive.result_injected', {
      turnId,
      silent,
      query,
      status: output.status,
      sent,
      searchMs,
      totalMs,
    })
  }
}
