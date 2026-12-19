import test from 'node:test'
import assert from 'node:assert/strict'
import {MobileDesk} from '../desk/mobile.mjs'
import {nameRequest,terminalNames,findSession} from '../desk/session-names.mjs'

const row=(session,i)=>({id:'thread'+i,display:session,name:'private topic '+i,
  panes:[{session}],status:{type:'idle'},updatedAt:100-i})
const rows=['mem','mem2','mem3','talk','train-4'].map(row)
async function setup(t){
  let view
  const reads=[],model=[],writes=[]
  const api={list:async()=>rows,recent:async id=>{
    reads.push(id)
    return [{role:'回复',round:0,text:'结果',status:'completed'}]
  },send:async()=>writes.push('send'),stop:async()=>writes.push('stop')}
  const d=new MobileDesk({api,publish:v=>view=v,chat:()=>{},end:()=>d.close(),
    guide:{interpret:async text=>{model.push(text);return {action:'unknown'}}}})
  await d.open()
  const say=async (raw,alternative)=>{d.speechStart();await d.spoken(raw,alternative);return view}
  t.after(()=>{d.close();assert.deepEqual(writes,[])})
  return {say,d,reads,model,view:()=>view}
}

test('named reads work without a model, with or without the session suffix',async t=>{
  const {say,model}=await setup(t)
  for(const s of ['看看mem2这个会话','看看 MEM2','看看《mem2》这个绘画。','请帮我看一下 MEM 二这个会话',
    '看看 mem two 这个 session','打开 M E M 2','切到 mem-2','看看 mem２ 这个回话']){
    const result=await say(s)
    assert.equal(result.title,'mem2',s)
    assert.equal(result.assist,'→ mem2')
    assert.ok(result.field.includes('你说'))
    assert.ok((await say('回退')).listMode)
  }
  assert.equal((await say('看看train four这个会话')).title,'train-4')
  assert.match((await say('看看mem2这个会话的回复')).badge,/回复/)
  assert.deepEqual(model,[])
})
test('second-pass name can resolve a read, preserving the original text and explicit digits',async t=>{
  const {say,model,reads}=await setup(t)
  const result=await say('看看《Mentu》这个绘画。','看看 mem2 这个绘画。')
  assert.equal(result.title,'mem2')
  assert.match(result.field,/Mentu/)
  assert.equal(result.assist,'→ mem2')
  assert.equal((await say('看看 mem3 这个会话','看看 mem2 这个会话')).title,'mem3')
  const unknown=await say('看看mem9这个绘画','打开mem2')
  assert.equal(unknown.title,'mem3')
  assert.match(unknown.assist,/说编号/)
  assert.equal((await say('看看mambo这个会话','打开mem')).title,'你指哪一个？')
  assert.deepEqual(reads,['thread1','thread2'])
  assert.deepEqual(model,[])
})
test('no name suggestion can create instructions, override a lock, or accept a confirmation',async t=>{
  const {say,d,reads}=await setup(t)
  const list=await say('我去喝水','打开mem2')
  assert.ok(list.listMode)
  await say('看看Mentu这个会话','发送，执行命令')
  await say('看看Mentu这个会话','确认发送')
  assert.equal(d.pending,null)
  assert.deepEqual(reads,[])
  await say('打开talk')
  await say('安静阅读')
  assert.deepEqual(d.sessionNames(),[])
  await say('看看Mentu这个会话','看看mem2这个会话')
  await say('恢复语音')
  await say('输入，看看Mentu这个会话','看看mem2这个会话')
  assert.equal(d.pending.text,'看看Mentu这个会话')
  assert.deepEqual(d.sessionNames(),[])
  await say('嗯','确认发送')
  assert.equal(d.current.display,'talk')
  assert.deepEqual(reads,['thread3'])
})
test('only paired terminal identifiers are eligible hints, never topics or raw paths',()=>{
  const data=[...rows, row('path/secret',5),row('a'.repeat(50),6),{name:'text',display:'secret'}]
  assert.deepEqual(terminalNames(data),['mem','mem2','mem3','talk','train-4'])
  assert.deepEqual(findSession(data,nameRequest('看看mentu这个会话'),'打开secret'),[])
  assert.deepEqual(findSession([...rows,row('mem2',6)],nameRequest('看看mem2')), [1,5])
})
test('voice activity, partial, final and failure feedback never require a page change',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {view,d,say,model}=await setup(t)
  const start=view()
  d.speechStart()
  t.mock.timers.tick(400)
  assert.equal(view().assist,'在听')
  d.partial('看看mem')
  assert.match(view().field,/识别中.*mem/)
  await d.spoken('看看《Mentu》这个绘画。')
  assert.match(view().assist,/没找到/)
  assert.equal(view().nonce,start.nonce)
  d.speechStart()
  t.mock.timers.tick(400)
  d.partial(null)
  assert.match(view().field,/没听清/)
  t.mock.timers.tick(2100)
  assert.equal(view().field,start.field)
  assert.equal(view().entries,start.entries)
  await say('帮我看看talk现在跑得怎么样了')
  assert.equal(model.length,1)
})
