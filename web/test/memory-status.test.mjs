import assert from 'node:assert/strict'
import test from 'node:test'
import {
  memoryActionLabel,
  memoryOperationParams,
  memoryStatusLabel,
  upsertMemoryOperation,
} from '../src/realtime/memory-status.js'

test('memory success labels require a terminal Gateway receipt with explicit success', () => {
  for (const [action, label] of [['remember', '已保存'], ['forget', '已删除']]) {
    assert.equal(memoryStatusLabel({ status: 'completed', action, ok: true }), label)
    for (const ok of [false, undefined, 'true']) {
      assert.equal(memoryStatusLabel({ status: 'completed', action, ok }), '记忆操作结果未确认')
    }
    assert.notEqual(memoryStatusLabel({ status: 'saving', action, ok: true }), label)
    assert.notEqual(memoryStatusLabel({ status: 'confirm_required', action }), label)
  }
})

test('an accepted write, unsupported deletion and search candidates have distinct non-terminal labels', () => {
  assert.equal(memoryStatusLabel({ status: 'accepted', action: 'remember', ok: true }), '保存请求已受理')
  assert.equal(memoryStatusLabel({ status: 'unsupported', action: 'forget' }), '暂不支持删除')
  assert.equal(memoryStatusLabel({ status: 'candidates' }), '候选记忆待核实')
  assert.equal(memoryStatusLabel({ status: 'not_found', action: 'search' }), '未查到记录')
})

test('memory action labels, params extraction and operation upserts track intercepted operations', () => {
  assert.equal(memoryActionLabel('search'), 'search · 查询记忆')
  assert.equal(memoryActionLabel('remember'), 'remember · 保存记忆')
  assert.equal(memoryActionLabel('forget'), 'forget · 删除记忆')

  assert.deepEqual(
    memoryOperationParams({ params: { query: ' 咖啡偏好 ', content: '' } }),
    [{ key: 'query', label: 'query', value: '咖啡偏好' }],
  )
  assert.deepEqual(
    memoryOperationParams({ params: { content: '最喜欢三文鱼寿司' } }),
    [{ key: 'content', label: 'content', value: '最喜欢三文鱼寿司' }],
  )

  let ops = upsertMemoryOperation([], {
    id: 'deleg-1',
    turnId: 'voice-100-1',
    action: 'search',
    status: 'found',
    params: { query: '咖啡' },
    items: [{ content: '喜欢美式咖啡', source: 'user-confirmed' }],
    result: '上次记录为「喜欢美式咖啡」，来源 用户确认',
    durationMs: 240,
  }, 1000)
  assert.equal(ops.length, 1)
  assert.equal(ops[0].params.query, '咖啡')
  assert.equal(ops[0].items[0].content, '喜欢美式咖啡')
  assert.equal(ops[0].durationMs, 240)

  ops = upsertMemoryOperation(ops, {
    id: 'deleg-2',
    turnId: 'voice-200-2',
    action: 'remember',
    status: 'saving',
    params: { content: '最喜欢三文鱼寿司' },
  }, 2000)
  assert.equal(ops.length, 2)
  assert.equal(ops[1].status, 'saving')

  ops = upsertMemoryOperation(ops, {
    id: 'deleg-2',
    turnId: 'voice-200-2',
    action: 'remember',
    status: 'completed',
    ok: true,
    params: { content: '最喜欢三文鱼寿司' },
    result: '已完成，记忆已保存。',
    durationMs: 310,
  }, 2310)
  assert.equal(ops.length, 2)
  assert.equal(ops[1].status, 'completed')
  assert.equal(ops[1].ok, true)
  assert.equal(ops[1].result, '已完成，记忆已保存。')
  assert.equal(ops[1].durationMs, 310)
  assert.equal(ops[1].createdAt, 2000)
})
