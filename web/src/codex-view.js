import { t } from './i18n.js'

export function sessionTitle(session) {
  return session.panes?.map(pane => pane.session).join(' / ') || session.name
}

export function sessionStatus(status) {
  if (status?.activeFlags?.includes('waitingOnApproval')) return t('等待授权')
  if (status?.activeFlags?.includes('waitingOnUserInput')) return t('等待输入')
  if (status?.type === 'active') return t('运行中')
  if (status?.type === 'idle') return t('空闲')
  if (status?.type === 'systemError') return t('运行出错')
  return t('未就绪')
}

export function userText(item) {
  return item.content?.map(part => part.type === 'text' ? part.text : t('［附件］')).join('\n') || item.text
}

// Pages arrive newest-first. Keep older pages while replacing live items by ID.
export function mergePage(previous, page, older = false) {
  if (!previous) return page
  const head = older ? previous : page
  const tail = older ? page : previous
  const seen = new Set(head.items.map(entry => entry.item.id))
  const rest = tail.items.filter(entry => !seen.has(entry.item.id))
  return { ...head, items: [...head.items, ...rest], nextCursor: older || rest.length ? tail.nextCursor : head.nextCursor }
}

export function timeline(items) {
  const rows = []
  for (const entry of [...items].reverse()) {
    const { item } = entry
    if (item.type === 'reasoning') continue
    if (['userMessage', 'agentMessage', 'plan'].includes(item.type)) {
      rows.push(entry)
    } else if (rows.at(-1)?.tools && rows.at(-1).turnId === entry.turnId) {
      rows.at(-1).tools.push(item)
    } else {
      rows.push({ ...entry, tools: [item] })
    }
  }
  return rows
}
