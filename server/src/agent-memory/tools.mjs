export const name = 'agent_memory'
const properties = {
  action: { type: 'string', enum: ['search', 'remember', 'update', 'delete', 'select', 'confirm', 'cancel', 'skip'] },
  query: { type: 'string', description: '检索或定位目标' },
  content: { type: 'string', description: '待保存的独立陈述' },
  choice: { type: 'integer', minimum: 1, description: '用户选择的候选序号' },
}

const definition = {
  type: 'function',
  function: {
    name, description: '查询个人记忆、提交草稿或确认操作。先定位目标并复述，下一轮明确确认才执行。',
    parameters: { type: 'object', properties, required: ['action'], additionalProperties: false },
  },
}

export function validOperation(input) {
  if (!properties.action.enum.includes(input?.action)) return false
  const required = { search: ['query'], remember: ['content'], update: ['query', 'content'],
    delete: ['query'], select: ['choice'] }[input.action] || []
  return Object.keys(input).every(key => key === 'action' || required.includes(key))
    && required.every(key => key === 'choice'
      ? Number.isInteger(input.choice) && input.choice > 0
      : typeof input[key] === 'string' && input[key].trim() && input[key].length <= 1000)
}

export function memoryToolSource(session) {
  return {
    tools: () => [{ name, definition, policy: { maxCallsPerTurn: 4, responseOnCancellation: 'none' } }],
    execute: (_name, args, context) => session.handleTool(args, context),
  }
}
