import assert from 'node:assert/strict'
import test from 'node:test'
import { memoryStatusLabel } from '../src/realtime/memory-status.js'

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
})
