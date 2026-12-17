export function memoryStatusLabel({ status, action, ok }) {
  const verb = { remember: '保存', update: '修改', delete: '删除' }[action]
  if (status === 'completed' && ok === true && verb) return '已' + verb
  if (status === 'saving' && verb) return verb + '中…'
  if (status === 'confirm_required') return '记忆待确认'
  if (status === 'found') return '历史记录'
  if (status === 'choose') return '选择记忆'
  if (status === 'skipped') return '已取消'
  if (status === 'completed' || status === 'unconfirmed') return '记忆操作结果未确认'
  return '个人记忆'
}
