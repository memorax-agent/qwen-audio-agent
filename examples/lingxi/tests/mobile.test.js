import test from 'node:test'
import assert from 'node:assert/strict'
import {MobileDesk,conversationView,timeLabel} from '../desk/mobile.mjs'
import {nativeAccess} from '../desk/native.mjs'

const now=Date.UTC(2026,11,18,9,5,0)
const history=[
  {role:'回复',text:'测试已完成。',at:now-60000,round:0,status:'completed'},
  {role:'你',text:'测试了吗？',at:now-120000,round:0,status:'completed'},
  {role:'回复',text:'开始测试。',at:now-240000,round:1,status:'completed'},
  {role:'你',text:'运行一下。',at:now-360000,round:1,status:'completed'}
]
async function setup(t){
  let view,clock=now
  const sent=[]
  const rows=Array.from({length:10},(_,i)=>({id:String(i),name:'这是对话标题'+i,display:'tmux'+i,
    panes:[{session:'tmux'+i}],status:{type:'idle'},updatedAt:now/1000-i*60,cwd:'/demo'}))
  const api={list:async()=>rows,recent:async()=>history,
    send:async(id,text)=>{sent.push([id,text]);return {status:'started'}}}
  const desk=new MobileDesk({api,now:()=>clock,publish:v=>view=v,chat:()=>{},end:()=>desk.close()})
  t.after(()=>desk.close())
  await desk.open()
  const say=async s=>{clock+=1400;desk.speechStart();await desk.spoken(s);return view}
  return {desk,say,view:()=>view,sent,rows,api}
}
test('mobile lists by terminal, keeps title secondary and uses Beijing dates and message times',async t=>{
  const {say,view}=await setup(t)
  assert.equal(view().entries.length,9)
  assert.equal(view().entries[0].name,'tmux0')
  assert.match(view().entries[0].sub,/对话标题/)
  assert.equal(view().entries[0].when,'17:05')
  assert.equal((await say('下一页')).entries[0].name,'tmux9')
  const page=await say('打开tmux1')
  assert.equal(page.title,'tmux1')
  assert.ok(page.lines.some(r=>r.style==='rightmeta'&&r.text.includes('17:03')))
  assert.ok(page.lines.some(r=>r.style==='leftmeta'&&r.text.includes('17:04')))
  assert.equal(page.lines.at(-1).text,'测试已完成。')
  assert.equal(timeLabel(now-86400000,now),'12/17 17:05')
  assert.equal(timeLabel(undefined,now),'')
})
test('streaming hypotheses can be revised or cleared, never select or submit',async t=>{
  const {desk,say,view,sent}=await setup(t)
  await say('第一个')
  const key=desk.nonce
  desk.speechStart()
  for(const partial of ['打开tmux1','嗯','输入，根据钢材','输入，根据刚才','确认发送']){
    desk.partial(partial)
    if(partial.startsWith('输入'))assert.equal(view().field,partial)
    else assert.equal(view().composing,false)
    assert.equal(desk.nonce,key)
    assert.equal(desk.pending,null)
    assert.equal(desk.current.id,'0')
  }
  desk.partial(null)
  assert.equal(view().composing,false)
  desk.partial('确认发送')
  assert.equal(view().composing,false)
  await say('输入，检查数据')
  desk.speechStart()
  desk.partial('确认发送')
  assert.deepEqual(sent,[])
  await desk.spoken('取消啊！')
  assert.equal(desk.pending,null)
  assert.match(view().field,/未发送/)
  assert.deepEqual(sent,[])
})
test('replace and append update the exact visible draft, invalidate old speech, and commit once',async t=>{
  const {desk,say,sent}=await setup(t)
  await say('第一个')
  const old=await say('输入，检查旧数据。')
  const edited=await say('改成，比较数据。')
  const full=await say('追加、保留原始数据。')
  assert.notEqual(old.nonce,edited.nonce)
  assert.notEqual(edited.nonce,full.nonce)
  assert.equal(full.draft.join(''),'比较数据。保留原始数据。')
  assert.deepEqual(sent,[])
  desk.speechStart(old.nonce)
  await desk.spoken('确认发送')
  assert.deepEqual(sent,[])
  await say('输入，比较数据。')
  await say('追加、保留原始数据。')
  await say('确认发送')
  await say('确认发送')
  assert.deepEqual(sent,[['0','比较数据。保留原始数据。']])
})
test('wrong recognition, changed tmux, switch, chat, too-long text and edits cannot send stale drafts',async t=>{
  const {desk,say,sent,rows}=await setup(t)
  for(const s of ['学校啊！','换一个会话','聊天','取消发送','改成，'+'长'.repeat(181)]){
    await say('打开tmux0')
    await say('输入，测试一下')
    await say(s)
    assert.equal(desk.pending,null)
    await say('确认发送')
  }
  await say('打开tmux0')
  const v=await say('发送，'+'测'.repeat(180))
  assert.equal(v.draft.length,7)
  assert.equal(v.draft.join('').length,180)
  rows[0]={...rows[0],display:'new'}
  assert.equal((await say('确认发送')).title,'会话已变化')
  assert.deepEqual(sent,[])
})
test('dense transcript fills at most 13 rows, preserves text, speakers and page jumps',async t=>{
  const {api,say,view}=await setup(t)
  const text='甲乙丙丁。'.repeat(360)
  api.recent=async()=>[{...history[0],text},history[1]]
  const {parts}=conversationView(await api.recent(),0,true,now)
  assert.equal(parts[0].length,13)
  assert.ok(parts.every(p=>p.length<=13))
  assert.equal(parts.flat().filter(r=>r.style==='answer').map(r=>r.text).join(''),text)
  await say('第一个')
  await say('最后一页')
  assert.ok(view().badge.includes(parts.length+'/'+parts.length))
})
test('queued work stays inline and never shows the old reply as a new answer',async t=>{
  const {api,say,desk,view}=await setup(t)
  api.send=async()=>({status:'queued'})
  api.latest=async()=>history.slice(0,2)
  await say('第一个')
  await say('输入，做第二次实验。')
  await say('确认发送')
  assert.equal(view().title,'tmux0')
  assert.equal(view().badge,'已排队')
  assert.ok(view().lines.some(l=>l.text.includes('做第二次实验')))
  clearTimeout(desk.followTimer)
  await desk.refreshLatest(desk.nonce,true)
  assert.equal(view().badge,'已排队')
  clearTimeout(desk.followTimer)
  const latest=[{role:'回复',text:'第二次实验已经结束',at:now+12000,round:0,status:'completed'},
    {role:'你',text:'做第二次实验。',at:now+5000,round:0,status:'completed'}]
  api.latest=api.recent=async()=>latest
  await desk.refreshLatest(desk.nonce,true)
  assert.equal(view().badge,'已完成')
  assert.equal(view().lines.at(-1).text,'第二次实验已经结束')
})
test('native adapter uses per-item times first, turn fallback second, no fabricated send times',async()=>{
  const api=nativeAccess({authorize(){},connection:async()=>({rpc:async op=>op==='thread/read'?{thread:{id:'test'}}:{data:[
    {startedAt:now/1000-20,completedAt:now/1000,status:'completed',items:[
      {type:'userMessage',content:[{type:'text',text:'开始'}],startedAtMs:now-19000},
      {type:'agentMessage',phase:'final_answer',text:'完成'}]}
  ]}})},'owner')
  const results=await api.recent('test')
  assert.deepEqual(results.map(m=>m.at),[now,now-19000])
})
