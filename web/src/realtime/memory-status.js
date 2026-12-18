export function memoryStatusLabel({ status, action, ok }) {
  const verb = { remember: '保存', forget: '删除' }[action]
  if (status === 'completed' && ok === true && verb) return '已' + verb
  if (status === 'saving' && verb) return verb + '中…'
  if (status === 'accepted') return '保存请求已受理'
  if (status === 'unsupported') return '暂不支持删除'
  if (status === 'candidates') return '候选记忆待核实'
  if (status === 'confirm_required') return '记忆待确认'
  if (status === 'found') return '历史记录'
  if (status === 'skipped') return '已取消'
  if (status === 'completed' || status === 'unconfirmed') return '记忆操作结果未确认'
  return '个人记忆'
}
