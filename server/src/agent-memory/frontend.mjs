import { readFileSync } from 'node:fs'
import { memoryContext } from './context.mjs'

const rules = readFileSync(new URL('./PROMPT.md', import.meta.url), 'utf8').trim()
const live = [
  '记忆操作直接委派给客户端。支持自定义 summary 时仅写 MEMORY 后跟一个 JSON 对象，不添加历史、解释或其他任务。',
  '示例 MEMORY {"action":"search","query":"门卡位置"}',
  'MEMORY {"action":"remember","content":"出差优先东航"}',
  'MEMORY {"action":"update","query":"门卡位置","content":"门卡在背包"}',
  'MEMORY {"action":"delete","query":"门卡位置"}',
  'MEMORY {"action":"select","choice":1} 或 MEMORY {"action":"confirm"}',
  '取消或不保存时 action 为 cancel 或 skip。普通任务不要使用 MEMORY 前缀。',
].join('\n')

// Tool execution is connection-local, so only the prompt is shared.
export const agentMemoryFrontend = {
  entries: [],
  handlers: () => ({}),
  context: ({ agentMemory }, { native }) => agentMemoryInstructions(agentMemory, native),
}

function agentMemoryInstructions(snapshot, native) {
  if (!snapshot) return ''
  return [rules, native ? live : '记忆操作调用 agent_memory 工具。', memoryContext(snapshot)]
    .filter(Boolean).join('\n')
}
