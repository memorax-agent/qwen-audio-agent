import test from 'node:test'
import assert from 'node:assert/strict'
import {MobileDesk,conversationView} from '../desk/mobile.mjs'
import {readable} from '../desk/markdown.mjs'
import {recentMessages} from '../desk/native.mjs'

const example=['## 测试结果','- **准确率**为 90%','- [日志](https://host/path(nested)?token=secret)','',
  '| 参数 | 数值 |','|---|---|','| 轮次 | 3 |','',
  '~~~js','if (enabled) {','    value = a_b ** 2','}','~~~','',
  '> 保留原始数据','- [x] 完成','- [ ] 重跑'].join('\n')
test('GFM content remains structured and inert through the native transcript and V9 pagination',()=>{
  const [m]=recentMessages([{type:'agentMessage',phase:'final_answer',text:example}])
  assert.match(m.text,/【测试结果】\n- 准确率为 90%\n- 日志/)
  assert.match(m.text,/参数 ｜ 数值\n轮次 ｜ 3/)
  assert.match(m.text,/已完成 · 完成\n待办 · 重跑/)
  assert.doesNotMatch(m.text,/https|token|secret|~~~|##|---|\*\*准确率/)
  const lines=conversationView([m],0,true,0).parts.flat()
  assert.ok(lines.some(r=>r.style==='leftmeta'&&r.text==='【测试结果】'))
  assert.ok(lines.some(r=>r.text.replaceAll('\u00a0',' ')==='|     value = a_b ** 2'))
  assert.ok(lines.every(r=>Array.from(r.text).length<=31))
})
test('previews of links, wide tables and code do not leak markup or attempt media embedding',()=>{
  assert.equal(readable('![图](https://example.org/a.png) 和 [链接](https://host/test(123))'),'图片 · 图 和 链接')
  const text=readable('| 任务 | 进展 |\n|--|--|\n| 录音 | '+'文'.repeat(80)+' |')
  assert.match(text,/1. 任务  录音\n进展  文/)
  assert.equal(readable('测试 `foo_bar` 和 **重点**'),'测试 foo_bar 和 重点')
  assert.equal(readable('~~~sh\necho **hello**\n~~~'),'【代码 · sh】\n| echo **hello**')
  assert.equal(Array.from(readable('😊'.repeat(2300))).length,1800)
})
async function boot(t){
  let v,n=0,queries=0
  const api={
    list:async()=>[{id:'one',name:'talk',cwd:'/test',updatedAt:1},{id:'two',name:'train',cwd:'/test',updatedAt:0}],
    recent:async()=>[{role:'回复',text:'字'.repeat(900),round:0,status:'completed'},{role:'你',text:'测试',round:0}]
  }
  const d=new MobileDesk({api,guide:{interpret:async()=>{queries++;return {action:'unknown',target:''}}},
    publish:x=>{v=x;n++},chat:()=>{},end:()=>d.close()})
  const say=async text=>{d.speechStart();d.partial(text);await d.spoken(text);return v}
  await d.open()
  t.after(()=>d.close())
  return {api,d,say,view:()=>v,count:()=>n,queries:()=>queries}
}
test('ambient speech produces no display events or LLM calls on list, message, overlay and older pages',async t=>{
  const {say,view,count,queries,d}=await boot(t)
  for(const cmd of ['', '打开 Talk','下一页','帮助','返回','查看详情','换一个会话']){
    if(cmd)await say(cmd)
    const before=view(),events=count()
    for(const noise of ['嗯。','噢','啊','嗯嗯','好吧','为了。','随便说一下','这个','我等一下去拿杯水。','这东西怎么还没弄好啊？','我刚才说的是下一页这三个字','昨天这个项目有点难']){
      await say(noise)
    }
    d.speechStart()
    d.partial(null)
    assert.equal(view(),before)
    assert.equal(count(),events)
    assert.equal(queries(),0)
  }
})
test('unmatched requests provide feedback in place, explicit input stays literal',async t=>{
  const {say,view,queries,d}=await boot(t)
  await say('打开 talk')
  const before=view()
  await say('帮我想想这个项目的结果')
  assert.equal(queries(),1)
  assert.equal(view().assist,'未匹配')
  assert.equal(view().lines,before.lines)
  d.guide.interpret=async()=>{throw Error('offline')}
  await say('帮我看看哪个项目最合适')
  assert.equal(view().nonce,before.nonce)
  assert.equal(view().lines,before.lines)
  assert.match(view().field,/帮我看看哪个项目最合适/)
  assert.equal(view().assist,'理解超时或失败')
  const draft=await say('输入，**原文** 和 foo_bar')
  assert.equal(draft.draft.join(''),'**原文** 和 foo_bar')
  await say('嗯')
  assert.equal(d.pending.text,'**原文** 和 foo_bar')
  assert.equal(d.spokenFor,null)
})
test('reading lock preserves page and ignores commands until resumed, including input and delayed polling',async t=>{
  const {api,say,d,view,count}=await boot(t)
  await say('第一个')
  let release
  api.latest=()=>new Promise(resolve=>release=resolve)
  const working=d.refreshLatest(d.nonce,false)
  await say('安静阅读')
  const before=count()
  release([{role:'你',round:0,text:'新任务'}])
  await working
  for(const phrase of ['下一页','输入，修改项目','确认发送','聊天','换一个会话','学校啊'])await say(phrase)
  assert.equal(count(),before)
  assert.match(view().field,/恢复语音/)
  assert.equal(d.page,0)
  assert.equal(d.pending,null)
  await say('恢复语音啊')
  await say('下一页')
  assert.equal(d.page,1)
  await say('上一夜啊')
  assert.equal(d.page,0)
  await say('安静阅读')
  await say('帮我退出灵犀')
  assert.equal(d.closed,true)
})
