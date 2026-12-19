import test from 'node:test'
import assert from 'node:assert/strict'
import {LiveDesk} from '../desk/live.mjs'
import {nativeAccess} from '../desk/native.mjs'
import {grid,wrap,pages,conversation} from '../desk/reader.mjs'

const body=v=>Array.from({length:9},(_,i)=>v['line'+(i+1)]||'').join('')
const q={role:'你',round:0,text:'今天进度如何？',status:'inProgress',update:'已完成第一步。'}
const previous=[{role:'回复',text:'昨天已完成。',round:1,status:'completed'},{role:'你',text:'昨天如何？',round:1,status:'completed'}]
const completed=[{role:'回复',round:0,text:'今天完成了。',status:'completed'},{...q,status:'completed',update:undefined}]
async function boot(t,version=8){
  let view
  const rows=Array.from({length:12},(_,i)=>({id:'id'+i,cwd:'/fake/project',name:'对话标题'+i,updatedAt:30-i,
    display:i===2?'talk':'project'+i,panes:i===0?[]:[{session:i===2?'talk':'project'+i}],status:{type:i===2?'active':'idle'}}))
  const api={list:async()=>rows,recent:async()=>[q,...previous],latest:async()=>[q]}
  const d=new LiveDesk({version,api,publish:v=>view=v,chat:()=>{}})
  await d.open()
  t.after(()=>d.close())
  const say=async(...items)=>{for(const text of items){d.speechStart();await d.spoken(text)}return view}
  return {api,d,say,rows,v:()=>view}
}

test('V8 lists nine mobile titles per page, ordered by pane, active status and time',async t=>{
  const {v,say,d}=await boot(t)
  assert.match(v().line1,/talk.*运行中.*对话标题2/)
  assert.match(v().line9,/project9/)
  assert.match((await say('下一页')).line1,/project10/)
  assert.match(v().line3,/project0/)
  await say('打开 Talk')
  assert.equal(d.current.id,'id2')
  assert.match(body(v()),/今天进度如何.*进展.*第一步/)
  assert.match(body(v()),/上一轮回复.*昨天/)
  assert.equal((await say('打开对话标题3')).title,'project3')
  assert.equal((await say('回到刚才那个会话')).title,'talk')
})
for(const version of [7,8])test('V'+version+' opens the conversation and follows the reply without another utterance',async t=>{
  const {api,say,d,v}=await boot(t,version)
  await say('第一个')
  assert.match(body(v()),/今天进度如何.*第一步/)
  assert.match(v().badge,/运行中/)
  api.latest=async()=>completed
  api.recent=async()=>[...completed,...previous]
  await d.refreshLatest(v().nonce,true)
  assert.match(v().badge,/已完成/)
  assert.match(body(v()),/今天进度如何.*今天完成了/)
  assert.match(body(await say('上一轮')),/昨天如何.*昨天已完成/)
  assert.match(body(await say('回到最新')),/今天完成了/)
})
test('late refresh cannot change an older conversation, instruction, another target, or chat',async t=>{
  for(const request of ['上一轮','发送，检查结果','打开project3','聊天','帮助','换一个会话']){
    const {say,api,d,v}=await boot(t)
    await say('打开talk')
    let resolve
    api.latest=()=>new Promise(r=>resolve=r)
    const work=d.refreshLatest(v().nonce,true)
    const before=await say(request)
    resolve(completed)
    await work
    assert.equal(v(),before)
    assert.equal(!!d.pending,request.startsWith('发送'))
  }
})
test('V8 text fits nine rows, preserves characters across page boundaries and avoids a dangling full stop',()=>{
  const layout=grid(8)
  const source='一'.repeat(25)+'。'
  const lines=wrap(source,25)
  assert.ok(lines[1].length>1)
  assert.equal(lines.join(''),source)
  const text='字'.repeat(1799)+'终'
  assert.equal(pages(text,layout).length,8)
  for(const input of [text,'一段话。'.repeat(441),'中英测试123abc，😊中文'.repeat(130)]){
    const parts=pages(input,layout)
    assert.equal(parts.flat().join(''),input)
    assert.ok(parts.every(p=>p.length<=9&&p.every(line=>Array.from(line).length<=25)))
    const card=conversation([{...completed[0],text:input},completed[1]],0,layout)
    assert.ok(card.parts.every(part=>part.length<=9))
    assert.ok(card.parts.flat().join('').endsWith(input))
  }
})
test('title provider is called and the live view only reads visible progress during a run',async()=>{
  const api=nativeAccess({
    list:async()=>({sessions:[{id:'id',name:'一段描述',panes:[{session:'term'}]}]}),authorize(){},
    connection:async()=>({rpc:async op=>op==='thread/read'?{thread:{id:'id'}}:{data:[{status:'inProgress',items:[
      {type:'userMessage',content:[{type:'text',text:'做测试'}]},{type:'agentMessage',phase:'commentary',text:'已经开始'},
      {type:'reasoning',text:'hidden'},{type:'commandExecution',text:'hidden'}]}]}})
  },'test',t=>'mobile-'+t.panes[0].session)
  assert.equal((await api.list())[0].display,'mobile-term')
  const latest=await api.latest('id')
  assert.equal(latest[0].update,'已经开始')
  assert.doesNotMatch(JSON.stringify(latest),/hidden/)
})
