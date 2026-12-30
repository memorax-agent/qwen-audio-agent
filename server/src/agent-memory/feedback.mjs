const verbs = { remember: '保存', forget: '删除' }
const KNOWN_ACTIONS = new Set(['search', 'remember', 'forget', 'confirm', 'cancel', 'skip'])
const describe = ({ action, content, query }) => action === 'forget'
  ? '删除与「' + query + '」相关的全部记忆' : '保存「' + content + '」'

export function operationParams(op) {
  if (!op || typeof op !== 'object') return undefined
  const params = {}
  if (typeof op.query === 'string' && op.query.trim()) params.query = op.query.trim()
  if (typeof op.content === 'string' && op.content.trim()) params.content = op.content.trim()
  return Object.keys(params).length ? params : undefined
}

export function receipt(output) {
  switch (output.status) {
    case 'candidates':
    case 'found': return (output.message || '上次记录为') + output.items.map(item =>
      '「' + item.content + '」' + (item.time ? '，记录时间 ' + item.time : '')
        + (item.source ? '，来源 ' + (item.source === 'user-confirmed' ? '用户确认' : item.source) : '')).join('。')
    case 'not_found': return output.message || '没有查到相关记忆，请如实告知用户。'
    case 'confirm_required': return '还没执行，请确认是否' + describe(output) + '？'
    case 'unsupported':
    case 'accepted': return output.message
    case 'completed': return '已完成，记忆已' + verbs[output.action] + '。'
    case 'unconfirmed': return '暂时无法确认是否已完成。请询问用户是否重试。'
    case 'skipped': return '本次操作已取消。'
    case 'unavailable': return '记忆服务暂时不可用，无法确认结果。'
    default: return '请用户重新说明要操作的记忆和内容。'
  }
}

export function memoryStatus(output, turnId, meta = {}) {
  const { status } = output
  if (['accepted', 'completed', 'unconfirmed', 'cancelled'].includes(status)) return null
  const rawAction = output.action || meta.action
  const action = KNOWN_ACTIONS.has(rawAction) ? rawAction : undefined
  const params = operationParams(output) || meta.params
  const result = meta.result ?? receipt(output)
  const base = {
    ...(meta.id ? { id: meta.id } : {}),
    status,
    ...(turnId !== undefined ? { turnId } : {}),
    ...(action ? { action } : {}),
    ...(params ? { params } : {}),
    ...(typeof meta.durationMs === 'number' ? { durationMs: meta.durationMs } : {}),
  }
  if (status === 'candidates') {
    return {
      ...base,
      ...(Array.isArray(output.items) ? { items: output.items } : {}),
      ...(result ? { result } : {}),
    }
  }
  if (status === 'found') {
    return {
      ...base,
      detail: output.items[0].content,
      ...(Array.isArray(output.items) ? { items: output.items } : {}),
      ...(result ? { result } : {}),
    }
  }
  if (status === 'confirm_required') {
    return {
      ...base,
      action: output.action,
      detail: describe(output),
      ...(result ? { result } : {}),
    }
  }
  return { ...base, detail: receipt(output), ...(result ? { result } : {}) }
}
