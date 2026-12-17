// Match the entire reply. A positive prefix followed by a correction or a
// different action must never approve the previous draft.
const affirmative = /^(?:对的?|是的?|好[的啊呀]?|可以|行啊?|没错|没问题|确认|确定|confirm|yes|ok(?:ay)?)$/iu
const prefix = /^(?:对的?|是的?|好[的啊呀]?|可以|行啊?|没错|没问题|[嗯恩哦噢]+)[，,、\s]*/u
const actionWords = {
  remember: /^(?:(?:记住|记一下|记下来|记上|保存|存下来|添加|save it|confirm save)吧?|记吧)$/iu,
  update: /^(?:修改|更新|改掉|改一下|改成这样|改|confirm update)吧?$/iu,
  delete: /^(?:删除|删掉|删了|忘掉|忘记|confirm delete)吧?$/iu,
}
const request = /^(?:请帮我|请|确认|确定|帮我|给我)[，,\s]*/u

export function draftReply(draft, transcript) {
  if (!draft) return null
  const text = transcript.trim().replace(/[，,。.!！、\s]+$/u, '')
  if (/^(?:[嗯恩哦噢][，,、\s]*)+$/u.test(text)) return { action: 'clarify' }
  if (affirmative.test(text)) return { action: 'confirm' }
  const rest = text.replace(prefix, '')
  const choice = draft.options && /^(?:选|选择|就)?第?([1-5一二三四五])(?:个|条)?$/u.exec(rest)?.[1]
  if (choice) return { action: 'select', choice: Number(choice) || ' 一二三四五'.indexOf(choice) }
  if (draft.attempt && /^(?:再确认一次|重试|再试一次|重试一下|retry)$/iu.test(rest)) return { action: 'confirm' }
  if (affirmative.test(rest)) return { action: 'confirm' }
  const verb = rest.replace(request, '')
  if (actionWords[draft.action].test(verb)
    || (draft.action === 'remember' && verb !== rest && verb === '记')) {
    return { action: 'confirm' }
  }
  return null
}
