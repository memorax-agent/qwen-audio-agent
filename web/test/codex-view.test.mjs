import test from 'node:test'
import assert from 'node:assert/strict'
import { mergePage, sessionTitle, timeline, userText } from '../src/codex-view.js'

test('session labels prefer tmux, with original names as fallback', () => {
  assert.equal(sessionTitle({ name: 'work', panes: [{ session: 'talk' }] }), 'talk')
  assert.equal(sessionTitle({ name: 'work', panes: [] }), 'work')
})

test('live updates replace partial messages, retain older pages and preserve the history cursor', () => {
  const item = (id, text) => ({ item: { id, type: 'agentMessage', text } })
  const old = { items: [item('a', 'partial')], nextCursor: 'first' }
  const page = mergePage(old, { items: [item('a', 'partial'), item('b', 'older')], nextCursor: 'second' }, true)
  const live = mergePage(page, { items: [item('a', 'done')], nextCursor: 'first' })
  assert.deepEqual(live.items.map(row => row.item.text), ['done', 'older'])
  assert.equal(live.nextCursor, 'second')
})

test('conversation groups adjacent tools by turn and keeps the answer after the prompt', () => {
  const rows = timeline([
    { item: { type: 'agentMessage', text: 'hello' } },
    { item: { type: 'commandExecution' } }, { item: { type: 'fileChange' } },
    { item: { type: 'reasoning' } },
    { item: { type: 'userMessage', content: [{ type: 'text', text: '你好' }] } },
  ])
  assert.equal(rows.length, 3)
  assert.equal(userText(rows[0].item), '你好')
  assert.equal(rows[1].tools.length, 2)
  assert.equal(rows[2].item.text, 'hello')
})
