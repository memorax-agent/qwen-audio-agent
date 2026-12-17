import { draftReply } from './confirmation.mjs'
import { validOperation } from './tools.mjs'

// Never parse commands from a transcript/history embedded in instruction.
export function parseMemoryDelegation(event, provider, pending) {
  // GPT Live reconstructs the objective from user speech, not the model's
  // summary. Only standalone commands can propose a change, never commit one.
  if (provider === 'openai-live' && !event.additions?.length) {
    const objective = String(event.input?.objective || '').trim()
    const reply = draftReply(pending, objective)
    if (reply) return reply
    const text = objective.replace(/[。！!？?]+$/u, '')
    if (/^(?:别记这条|不要保存|取消保存|取消删除|取消修改)$/u.test(text)) return { action: 'skip' }
    const remember = /^(?:请|帮我)?记(?:住|一下)[，,：: ]*(.+)$/u.exec(text)
    if (remember) return { action: 'remember', content: remember[1] }
    const remove = /^(?:请|帮我)?忘掉[，,：: ]*(.+)$/u.exec(text)
    if (remove) return { action: 'delete', query: remove[1] }
    const update = /^把(.+?)的记忆改成(.+)$/u.exec(text)
    if (update) return { action: 'update', query: update[1], content: update[2] }
    const query = /^(?:我的)?(.{1,24}?)(?:放在?哪[儿里]?了?|在哪里|在哪儿)$/u.exec(text)
    if (query) return { action: 'search', query: query[1] }
    // A bare “...呢” may refer to ongoing work. Limit this shortcut to personal belongings.
    const object = /^(?:我的)?([\p{Script=Han}]{0,8}(?:卡|钥匙|钱包|手机|耳机|眼镜|证件|护照))呢$/u.exec(text)
    if (object) return { action: 'search', query: object[1] }
    if (text.startsWith('查一下记忆')) return { action: 'search', query: text.slice(5).trim() }
  }
  const units = [event.input, ...(event.additions || [])]
  const marked = units.filter(u => typeof u?.objective === 'string' && /^MEMORY\b/i.test(u.objective.trim()))
  if (!marked.length) return null
  if (units.length === 1) {
    const match = /^MEMORY\s+(\{[\s\S]*\})$/.exec(marked[0].objective.trim())
    if (match) {
      try {
        const op = JSON.parse(match[1])
        if (validOperation(op)) return op
      } catch { /* Ask for clarification rather than forwarding to a worker. */ }
    }
  }
  return { action: 'clarify' }
}
