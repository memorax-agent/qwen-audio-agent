export function memoryStatusLabel({ status, action, ok }) {
  const verb = { remember: '保存', forget: '删除' }[action]
  if (status === 'completed' && ok === true && verb) return '已' + verb
  if (status === 'saving' && verb) return verb + '中…'
  if (status === 'searching') return '检索中…'
  if (status === 'accepted') return '保存请求已受理'
  if (status === 'unsupported') return '暂不支持删除'
  if (status === 'candidates') return '候选记忆待核实'
  if (status === 'confirm_required') return '记忆待确认'
  if (status === 'found') return '历史记录'
  if (status === 'not_found') return '未查到记录'
  if (status === 'skipped') return '已取消'
  if (status === 'clarify') return '需补充说明'
  if (status === 'unavailable') return '记忆服务不可用'
  if (status === 'completed' || status === 'unconfirmed') return '记忆操作结果未确认'
  return '个人记忆'
}

const ACTION_LABELS = {
  search: 'search · 查询记忆',
  remember: 'remember · 保存记忆',
  forget: 'forget · 删除记忆',
  confirm: 'confirm · 确认提交',
  cancel: 'cancel · 取消操作',
  skip: 'skip · 跳过保存',
}

export function memoryActionLabel(action) {
  return ACTION_LABELS[action] || (action ? String(action) : '记忆操作')
}

export function memoryOperationParams(event) {
  const rows = []
  const query = event?.params?.query
  const content = event?.params?.content
  if (typeof query === 'string' && query.trim()) rows.push({ key: 'query', label: 'query', value: query.trim() })
  if (typeof content === 'string' && content.trim()) rows.push({ key: 'content', label: 'content', value: content.trim() })
  return rows
}

export function upsertMemoryOperation(items, event, now = Date.now()) {
  if (!event || typeof event !== 'object') return items
  const key = event.id || (
    event.turnId && event.action && ['saving', 'completed', 'accepted', 'unconfirmed', 'unsupported', 'not_found'].includes(event.status)
      ? `${event.turnId}:${event.action}`
      : `${event.turnId || 'memory'}:${event.action || event.status || 'op'}:${items.length}`
  )
  const index = items.findIndex(item => item.key === key)
  const existing = index >= 0 ? items[index] : null
  const next = {
    ...(existing || {}),
    key,
    id: event.id || existing?.id || key,
    turnId: event.turnId || existing?.turnId || '',
    action: event.action || existing?.action || '',
    status: event.status,
    ok: event.ok,
    detail: event.detail ?? (event.status === 'candidates' ? undefined : existing?.detail),
    params: event.params || existing?.params,
    items: Array.isArray(event.items) ? event.items : existing?.items,
    result: event.result ?? existing?.result,
    durationMs: typeof event.durationMs === 'number' ? event.durationMs : existing?.durationMs,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  }
  if (index >= 0) {
    const updated = items.slice()
    updated[index] = next
    return updated
  }
  return [...items, next].slice(-60)
}

export function partitionMemoryOperations(items = []) {
  if (!Array.isArray(items) || items.length === 0) {
    return { latest: null, history: [] }
  }
  const latest = items[items.length - 1]
  const history = items.slice(0, -1).reverse()
  return { latest, history }
}
