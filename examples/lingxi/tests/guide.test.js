import test from 'node:test'
import assert from 'node:assert/strict'
import {LiveDesk} from '../desk/live.mjs'
import {createGuide} from '../desk/guide.mjs'
import {nativeAccess} from '../desk/native.mjs'

async function fixture(t){
  const writes=[],chats=[],summaries=[],checks=[]
  const rows=['talk','模型训练','电池','图像实验','语音评测'].map((name,i)=>({id:'session'+i,name,updatedAt:10-i,cwd:'/test/'+i}))
  const api={
    list:async()=>rows,topic:async id=>id,
    recent:async id=>[{role:'回复',text:'答'+id,round:0},{role:'你',text:'问'+id,round:0},
      {role:'回复',text:'旧答'+id,round:1},{role:'你',text:'旧问'+id,round:1}],
    progress:async id=>{checks.push(id);return {status:'已完成',question:'问'+id,answer:'答'+id}},
    status:async()=>({running:true,turnId:'one'}),
    send:async(...args)=>writes.push(args),stop:async(...args)=>writes.push(args)
  }
  const guide={
    interpret:async raw=>raw.includes('语音实验')?{action:'progress',target:'语音实验'}:
      raw.includes('那几个')?{action:'list',target:'语音'}:
      raw.includes('不存在')?{action:'open',target:'无'}:{action:'unknown',target:''},
    find:async target=>target==='语音实验'?[4]:target==='语音'?[4,0]:[],
    summarize:async(q,a)=>{summaries.push([q,a]);return '本轮重点'}
  }
  let view,clock=0
  const d=new LiveDesk({api,guide,publish:v=>view=v,now:()=>clock,end:()=>d.close(),chat:(type,text)=>{if(type==='chat')chats.push(text)}})
  await d.open()
  t.after(()=>d.close())
  const say=async(...lines)=>{for(const s of lines){clock+=1900;d.speechStart();await d.spoken(s)}return view}
  return {d,say,guide,api,writes,chats,summaries,checks}
}

const states={
  列表:[],翻页:['下一页'],提问:['第二个'],答复:['第二个','看回复'],详情:['第二个','查看详情'],
  帮助:['第二个','帮助'],进度:['第二个','查看进度'],摘要:['第二个','总结一下'],聊天:['聊天'],
  预览:['第二个','发送，检查结果'],停止:['第二个','停止任务'],候选:['找做语音的那几个项目'],
  未命中:['第二个','打开不存在的项目'],未听懂:['第二个','随口说一句'],待选:['看回复']
}
for(const [name,setup] of Object.entries(states)){
  test('cross-screen navigation from '+name,async t=>{
    for(const [request,title,id] of [['换一个会话','选择会话',undefined],['打开 Talk','talk','session0'],
      ['切到做语音实验的项目，看看它跑完没有','已完成','session4']]){
      const {d,say,writes,chats}=await fixture(t)
      await say(...setup)
      const v=await say(request)
      assert.equal(v.title.split(' · ')[0],title)
      assert.equal(d.current?.id,id)
      assert.ok(!d.inChat&&!d.pending)
      if(title==='已完成')assert.match(v.line1,/答session4/)
      await say('确认发送','确认停止')
      assert.deepEqual([writes,chats],[[],[]])
    }
  })
}
test('follow-up choice keeps the requested view, can refer to entries beyond the first page, and clears on mode change',async t=>{
  const {say,checks,d}=await fixture(t)
  assert.equal((await say('看回复','下一页','第五个')).line1,'答session4')
  assert.equal((await say('列表','查看进度','打开talk')).title,'已完成')
  assert.deepEqual(checks,['session0'])
  assert.equal((await say('列表','总结一下','第二个')).badge,'本轮摘要')
  const opened=await say('列表','看回复','聊天','打开talk')
  assert.match(opened.line1,/问session0/)
  assert.match(opened.line2,/答session0/)
  assert.equal((await say('回到刚才那个会话')).title,'模型训练')
  await say('打开不存在的项目')
  assert.equal(d.current,null)
})
test('reading can break at a pause instead of orphaning a few characters, with exact content and page count',async t=>{
  const {api,say}=await fixture(t)
  const text='三次测试均未丢帧，播放提示音时录音仍然连续。最大间隔为六十七毫秒，下一步需要在真实的眼镜上复测。'
  api.recent=async()=>[{role:'回复',text,round:0}]
  const first=await say('打开 talk','看回复')
  const last=await say('最后一页')
  const body=v=>v.line1+v.line2+v.line3
  assert.equal(body(first)+body(last),text)
  assert.match(body(last),/^下一步/)
  assert.match(last.action,/上一页/)
  assert.equal(body(await say('上一页')),body(first))
})
test('a topic with two matches requires an explicit choice in the on-screen order',async t=>{
  const {d,say}=await fixture(t)
  const v=await say('第二个','找做语音的那几个项目')
  assert.equal(d.current,null)
  assert.match(v.line1,/语音评测/)
  assert.equal((await say('第三个')).title,'你指哪一个？')
  assert.equal((await say('第二个')).title,'talk')
  assert.equal((await say('找做语音的那几个项目','看第二个的回复')).line1,'答session0')
})
test('summarize only the displayed round, return to original, do not invent a missing answer',async t=>{
  const {say,summaries,api}=await fixture(t)
  assert.equal((await say('第一个','看回复','上一轮','总结一下')).badge,'上一轮摘要')
  assert.equal((await say('看原文')).line1,'旧答session0')
  api.recent=async()=>[{role:'你',text:'任务',round:0},{role:'回复',text:'不能混进摘要',round:1}]
  assert.equal((await say('看提问','总结一下')).badge,'本轮提问摘要')
  assert.deepEqual(summaries,[['旧问session0','旧答session0'],['任务','']])
})
test('an interrupted or failed lookup cannot retarget, send, stop or block direct commands',async t=>{
  const {d,say,guide,writes}=await fixture(t)
  await say('第二个')
  let release
  guide.interpret=()=>new Promise(resolve=>release=resolve)
  const pending=say('查一查项目')
  d.interruptLookup()
  release({action:'open',target:'talk'})
  await pending
  assert.equal(d.current.id,'session1')
  guide.interpret=async()=>{throw Error('timeout')}
  assert.equal((await say('查一查项目')).title,'暂时无法理解')
  for(const action of ['send','stop','确认发送','confirm','constructor']){
    guide.interpret=async()=>({action,target:'1'})
    await say('随口说一句','确认发送')
    assert.ok(!d.pending)
  }
  assert.equal((await say('看回复')).line1,'答session1')
  assert.deepEqual(writes,[])
})
test('chat and Codex commands are isolated and targetless commands are never cached',async t=>{
  const {d,say,writes,chats}=await fixture(t)
  await say('聊天','一加一等于几','发送，测试','第二个','确认发送')
  assert.deepEqual(chats,['一加一等于几'])
  assert.deepEqual(writes,[])
  assert.equal(d.current.id,'session1')
  await say('帮我退出灵犀')
  assert.ok(d.closed)
})
test('guide checks the read-only schema and indices, scrubs links, credentials and parent paths',async()=>{
  const requests=[]
  const responses=[{action:'send',target:'1'},{matches:[1,9]},{matches:[2,2,1]},'确认发送','结果可靠']
  const guide=createGuide({key:'fake',request:async(url,opt)=>{
    assert.match(url,/^http:\/\/127\.0\.0\.1:18390\//)
    requests.push(opt.body)
    const x=responses.shift()
    return {ok:true,json:async()=>({choices:[{message:{content:typeof x==='string'?x:JSON.stringify(x)}}]})}
  }})
  const rows=[{name:'测试',cwd:'/private-path/demo',topic:'token=abcdef，https://hidden.tld/test'},{name:'test'}]
  assert.equal((await guide.interpret('打开第一个','列表')).action,'unknown')
  assert.deepEqual(await guide.find('测试',rows),[])
  assert.deepEqual(await guide.find('测试',rows),[1,0])
  await assert.rejects(guide.summarize('令牌','答案'))
  assert.equal(await guide.summarize('password: abcdef','答案'),'结果可靠')
  assert.doesNotMatch(requests.join(''),/private-path|abcdef|hidden\.tld/)
})
test('progress reads unprivileged text and status only, including approvals',async()=>{
  const calls=[]
  let waiting=false
  const service={authorize(){},pending:()=>[],permissions:new Map(),connection:async()=>({async rpc(op){
    calls.push(op)
    if(op==='thread/read')return {thread:{id:'test',status:{activeFlags:waiting?['waitingOnApproval']:[]}}}
    return {data:[{status:'completed',items:[{type:'agentMessage',phase:'commentary',text:'secret'},
      {type:'agentMessage',phase:'final_answer',text:'完成'},{type:'userMessage',content:[{type:'text',text:'检查'}]}]}]}
  }})}
  const api=nativeAccess(service,'test')
  const snap=await api.progress('test')
  assert.equal(snap.answer,'完成')
  assert.equal(snap.question,'检查')
  assert.equal(snap.status,'已完成')
  assert.deepEqual(calls,['thread/read','thread/turns/list'])
  waiting=true
  assert.equal((await api.progress('test')).status,'等待授权')
})
