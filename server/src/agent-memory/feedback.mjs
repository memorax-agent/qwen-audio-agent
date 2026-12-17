const verbs = { remember: '保存', update: '修改', delete: '删除' }
const describe = ({ action, target, content }) => action === 'update'
  ? '将「' + target + '」改为「' + content + '」' : verbs[action] + '「' + (target || content) + '」'

export function receipt(output) {
  switch (output.status) {
    case 'found': return '上次记录为' + output.items.map(item =>
      '「' + item.content + '」' + (item.time ? '，记录时间 ' + item.time : '')
        + (item.source ? '，来源 ' + (item.source === 'user-confirmed' ? '用户确认' : item.source) : '')).join('。')
    case 'not_found': return output.message || '没有查到相关记忆，请如实告知用户。'
    case 'choose': return '有多条匹配，尚未执行。请用户选择。' + output.items.map((item, i) => (i + 1) + '、' + item.content).join('。')
    case 'confirm_required': return '还没执行，请确认是否' + describe(output) + '？'
    case 'completed': return '已完成，记忆已' + verbs[output.action] + '。'
    case 'unconfirmed': return '暂时无法确认是否已完成。请询问用户是否重试。'
    case 'skipped': return '本次操作已取消。'
    case 'unavailable': return '记忆服务暂时不可用，无法确认结果。'
    default: return '请用户重新说明要操作的记忆和内容。'
  }
}

export function memoryStatus(output, turnId) {
  const { status } = output
  if (status === 'found') return { status, turnId, detail: output.items[0].content }
  if (status === 'confirm_required') return { status, turnId, action: output.action, detail: describe(output) }
  if (['completed', 'unconfirmed', 'cancelled'].includes(status)) return null
  return { status, turnId, detail: receipt(output) }
}
