const verbs = { remember: '保存', forget: '删除' }
const describe = ({ action, content, query }) => action === 'forget'
  ? '删除与「' + query + '」相关的全部记忆' : '保存「' + content + '」'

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

export function memoryStatus(output, turnId) {
  const { status } = output
  if (status === 'candidates') return { status, turnId }
  if (status === 'found') return { status, turnId, detail: output.items[0].content }
  if (status === 'confirm_required') return { status, turnId, action: output.action, detail: describe(output) }
  if (['accepted', 'completed', 'unconfirmed', 'cancelled'].includes(status)) return null
  return { status, turnId, detail: receipt(output) }
}
