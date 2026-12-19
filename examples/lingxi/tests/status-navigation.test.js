import test from 'node:test'
import assert from 'node:assert/strict'
import {MobileDesk} from '../desk/mobile.mjs'

async function setup(t){
  const view=[],model=[],reads=[],writes=[]
  const rows=['idle','active','active','idle','idle','active'].map((type,i)=>({
    id:'thread'+i,display:'p'+i,name:'题目'+i,panes:i?[{session:'p'+i}]:[],updatedAt:10-i,
    status:{type,activeFlags:i===1?['waitingOnApproval']:i===5?['waitingOnUserInput']:[]}
  }))
  const api={list:async()=>rows,
    recent:async id=>{reads.push(id);return [{role:'你',text:'问'+id,round:0},{role:'回复',text:'答'+id,round:0}]},
    progress:async id=>({status:'已完成',answer:id}),
    send:async()=>writes.push('send'),stop:async()=>writes.push('stop')}
  const desk=new MobileDesk({api,guide:{interpret:async s=>{model.push(s);return {action:'unknown',target:''}}},
    chat:()=>{},publish:v=>view.push(v)})
  await desk.open()
  const say=async s=>{desk.speechStart();await desk.spoken(s);return view.at(-1)}
  t.after(()=>{desk.close();assert.deepEqual(model,[]);assert.deepEqual(writes,[])})
  return {desk,say,view,reads,rows}
}
test('first idle means first idle in the phone list order, never global #1 or an unrelated topic',async t=>{
  const {say,view,desk}=await setup(t)
  assert.equal(view.at(-1).entries[0].state,'● 待授权')
  for(const text of ['看看空闲的第一个会话','帮我看一下第一个空闲的 session','打开空闲会话里的第1个','看看空闲的第一个绘画。']){
    assert.equal((await say(text)).title,'p3')
    assert.equal(desk.current.id,'thread3')
    await say('换一个会话')
  }
  assert.equal((await say('打开第二个空闲会话')).title,'p4')
  assert.equal((await say('打开第二二个空闲绘画。')).title,'p4')
  assert.equal((await say('看看最后一个空闲会话')).title,'p0')
  assert.equal((await say('看看正在运行的第一个会话')).title,'p2')
  assert.equal((await say('打开第一个待授权会话')).title,'p1')
  assert.equal((await say('打开待输入的第一个会话')).title,'p5')
})
test('status selection honours requested reply, progress, follow-ups and filtered lists',async t=>{
  const {say,view,desk}=await setup(t)
  await say('查看空闲的第一个会话的最新回复')
  assert.match(view.at(-1).badge,/回复/)
  assert.equal((await say('看看第一个空闲会话的进度')).title,'已完成')
  assert.equal(desk.current.id,'thread3')
  await say('只看空闲会话')
  assert.equal(view.at(-1).entries.length,3)
  assert.equal((await say('第二个')).title,'p4')
  await say('聊天')
  assert.equal((await say('看看空闲的第一个会话')).title,'p3')
  await say('换会话')
  await say('看回复')
  assert.match((await say('空闲的第二个')).badge,/回复/)
})
test('no match, out of range and changed ordering never guess',async t=>{
  const {say,desk,rows,reads}=await setup(t)
  assert.equal((await say('看看空闲的第二三个会话')).title,'请重说会话编号')
  assert.equal((await say('打开第0个空闲会话')).title,'请重说会话编号')
  assert.equal((await say('看看第三个运行中的会话')).title,'只有 1 个运行中会话')
  rows[3].updatedAt=0
  assert.equal((await say('看看空闲的第一个会话')).title,'顺序已变，请重新选择')
  rows.forEach(r=>{r.status={type:'active'}})
  assert.equal((await say('看看第一个空闲会话')).title,'没有空闲会话')
  assert.equal(desk.current,null)
  assert.deepEqual(reads,[])
})
test('quiet reading, background speech and the explicit write preview remain independent',async t=>{
  const {say,desk,reads}=await setup(t)
  await say('安静阅读')
  await say('看看空闲的第一个会话')
  await say('恢复语音')
  await say('我等空闲的时候再看')
  assert.deepEqual(reads,[])
  await say('第一个')
  await say('输入，看看空闲的第一个会话')
  assert.equal(desk.pending.text,'看看空闲的第一个会话')
  await say('看看第一个空闲会话')
  assert.equal(desk.current.id,'thread3')
  assert.equal(desk.pending,null)
  await say('确认发送')
})
