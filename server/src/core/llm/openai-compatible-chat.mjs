// One stateless chat-completions request against any OpenAI-compatible
// endpoint. Returning null for incomplete configuration lets optional
// background analysis disable itself without affecting the voice runtime.
export function createOpenAiCompatibleTextCall({
  baseUrl,
  apiKey,
  model,
  timeoutMs = 10_000,
  extraBody = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!apiKey || !baseUrl || !model) return null
  return async ({ system, user }) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const request = async (includeOptional) => fetchImpl(
        `${baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            ...(includeOptional ? { temperature: 0, ...(extraBody || {}) } : {}),
          }),
          signal: controller.signal,
        },
      )
      // Some OpenAI-compatible models reject optional sampling parameters.
      // Retry once with the smallest common request shape; the timeout remains
      // shared so a compatibility retry cannot double the caller's deadline.
      let response = await request(true)
      if (response.status === 400) {
        await response.body?.cancel?.()
        response = await request(false)
      }
      if (!response.ok) {
        const detail = String(await response.text().catch(() => ''))
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 300)
        throw new Error(
          `text model request failed: ${response.status}${detail ? ` ${detail}` : ''}`,
        )
      }
      const payload = await response.json()
      return String(payload?.choices?.[0]?.message?.content || '')
    } finally {
      clearTimeout(timer)
    }
  }
}

// Streaming chat-completions helper for low-TTFT progressive decisions.
// onToken(delta, accumulated) may return false to abort the stream early.
export function createOpenAiCompatibleStreamCall({
  baseUrl,
  apiKey,
  model,
  timeoutMs = 3_500,
  extraBody = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!apiKey || !baseUrl || !model) return null
  return async ({ system, user, signal, onToken }) => {
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) controller.abort()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let accumulated = ''
    try {
      const request = includeOptional => fetchImpl(
        `${baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            stream: true,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            ...(includeOptional ? { temperature: 0, ...(extraBody || {}) } : {}),
          }),
          signal: controller.signal,
        },
      )
      let response = await request(true)
      if (response.status === 400) {
        await response.body?.cancel?.()
        response = await request(false)
      }
      if (!response.ok) {
        const detail = String(await response.text().catch(() => ''))
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 300)
        throw new Error(
          `text model stream failed: ${response.status}${detail ? ` ${detail}` : ''}`,
        )
      }
      const reader = response.body?.getReader?.()
      if (!reader) {
        const payload = await response.json()
        const text = String(payload?.choices?.[0]?.message?.content || '')
        if (text) onToken?.(text, text)
        return text
      }
      const decoder = new TextDecoder()
      let buffer = ''
      let stoppedEarly = false
      while (!stoppedEarly) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newlineIndex
        while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newlineIndex).trim()
          buffer = buffer.slice(newlineIndex + 1)
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (!data || data === '[DONE]') {
            stoppedEarly = true
            break
          }
          let chunk
          try { chunk = JSON.parse(data) } catch { continue }
          const delta = chunk?.choices?.[0]?.delta?.content
          if (typeof delta !== 'string' || !delta) continue
          accumulated += delta
          if (onToken?.(delta, accumulated) === false) {
            stoppedEarly = true
            controller.abort()
            break
          }
        }
      }
      await reader.cancel().catch(() => {})
      return accumulated
    } catch (error) {
      if (controller.signal.aborted && !signal?.aborted) return accumulated
      throw error
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
}
