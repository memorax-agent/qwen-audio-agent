export const name = 'agent_memory'
const properties = {
  action: { type: 'string', enum: ['search', 'remember', 'forget', 'confirm', 'cancel', 'skip'] },
  query: { type: 'string', description: '检索内容或要遗忘的语义范围' },
  content: { type: 'string', description: '待保存的独立陈述' },
}

const definition = {
  type: 'function',
  function: {
    name, description: '查询个人记忆、提交草稿或确认操作。写入或遗忘必须先调用 remember/forget 拿到 confirm_required 后再复述草稿请用户确认（改口或补充时重新调用覆盖草稿），用户确认后调用 confirm 执行。',
    parameters: { type: 'object', properties, required: ['action'] },
  },
}

export function validOperation(input) {
  if (!properties.action.enum.includes(input?.action)) return false
  const required = { search: ['query'], remember: ['content'], forget: ['query'] }[input.action] || []
  return required.every(key => typeof input[key] === 'string' && input[key].trim() && input[key].length <= 1000)
}

export function memoryToolSource(session) {
  return {
    tools: () => [{ name, definition, policy: { maxCallsPerTurn: 4, responseOnCancellation: 'none' } }],
    execute: (_name, args, context) => session.handleTool(args, context),
  }
}
