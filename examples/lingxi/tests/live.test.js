import test from 'node:test'
import assert from 'node:assert/strict'
import {LiveDesk} from '../desk/live.mjs'
import {nativeAccess,recentMessages} from '../desk/native.mjs'

async function setup(t){
  let v,clock=0
  const sent=[],chat=[],stop=[]
  const rows=Array.from({length:7},(_,i)=>({id:'session0000'+i,name:'实验'+(i+1),updatedAt:10-i,cwd:'/project'}))
  const api={
    list:async()=>rows,
    async recent(id){return [{role:'回复',text:'最新答复'+id},{role:'你',text:'检查'.repeat(23)+'结果'},{role:'回复',text:'更早答复'}]},
    async status(){return {running:true,turnId:'turn1'}},
    async send(id,text){sent.push({id,text});return {status:'started'}},
    async stop(id,turnId){stop.push({id,turnId});return true}
  }
  const desk=new LiveDesk({api,publish:view=>v=view,now:()=>clock,chat:(type,text)=>chat.push({type,text}),end:()=>desk.close()})
  const say=async s=>{clock+=2200;desk.speechStart();await desk.spoken(s)}
  const touch=async(dir=0)=>{clock+=1300;await desk.gesture({nonce:v.nonce,dir})}
  await desk.open()
  t.after(()=>desk.close())
  return {desk,sent,chat,stop,say,touch,view:()=>v,advance:ms=>clock+=ms}
}
test('list is spoken, taps and swipes never close or select, messages and pages stay in the same session',async t=>{
  const {say,touch,view,desk}=await setup(t)
  for(const i of [0,-1,0,1,0])await touch(i)
  assert.equal(desk.closed,false)
  assert.equal(desk.current,null)
  assert.match(view().line3,/实验3/)
  await say('下一页')
  assert.match(view().line1,/实验4/)
  await say('选第六个')
  assert.equal(view().title,'实验6')
  assert.match(view().line1,/检查/)
  assert.match(view().line2,/最新答复/)
  await say('看提问')
  await say('下一页')
  assert.match(view().line1,/结果/)
  await say('上一条')
  assert.equal(view().line1,'更早答复')
  await say('看回复')
  assert.match(view().line1,/最新答复/)
  assert.equal(desk.current.id,'session00005')
  await say('退出灵犀')
  assert.equal(desk.closed,true)
})
test('a vague request on a list asks for a number and never picks a project on its own',async t=>{
  const {desk,say,view,sent,stop}=await setup(t)
  assert.match(view().badge,/第 1 页.*共 3 页/)
  const choices=[view().line1,view().line2,view().line3]
  for(const utterance of ['可以的，查看一下这个会话。','可以的，查看一下这个绘画。','看一下这个','看回复','帮我看看这个 session 的内容']){
    await say(utterance)
    assert.equal(view().title,'想看哪一个？')
    assert.deepEqual([view().line1,view().line2,view().line3],choices)
    assert.equal(desk.current,null)
  }
  await say('我不知道说什么')
  assert.equal(view().title,'请说会话编号')
  await say('下一页')
  assert.match(view().action,/第4个/)
  await say('麻烦帮我查看一下第5个会话的最新回复')
  assert.equal(view().title,'实验5')
  assert.match(view().line1,/最新答复/)
  await say('可以的查看一下这个会话')
  assert.match(view().line1,/检查/)
  assert.equal(desk.current.id,'session00004')
  await say('请帮我看一下这个会话的回复吗')
  assert.match(view().line1,/最新答复/)
  await say('请帮我查看一下第二个绘画。')
  assert.equal(view().title,'实验2')
  await say('查看一下这个绘画。')
  assert.match(view().line1,/检查/)
  assert.deepEqual([sent,stop],[[],[]])
})
test('open this resolves only a specific session, never approves an instruction',async t=>{
  const {desk,say,view,sent}=await setup(t)
  await say('好，就打开这个。')
  assert.equal(view().title,'想看哪一个？')
  assert.equal(desk.current,null)
  await say('好，那就打开第二个。')
  assert.equal(view().title,'实验2')
  await say('看回复')
  await say('好就打开这个')
  assert.match(view().line1,/检查/)
  assert.equal(desk.current.id,'session00001')
  await say('发送，测试')
  await say('好，就打开这个。')
  assert.equal(view().title,'已取消')
  assert.equal(sent.length,0)
  await say('列表')
  await say('下一页')
  await say('下一页')
  await say('好的，那就打开这个会话吧。')
  assert.equal(view().title,'实验7')
})
test('a numbered instruction remains literal and polite speech cannot confirm it',async t=>{
  const {say,view,desk,sent}=await setup(t)
  await say('请帮我查看一下第二个会话')
  await say('发送，查看一下第三个会话')
  assert.equal(desk.current.id,'session00001')
  assert.equal(view().line1,'查看一下第三个会话')
  await say('可以的，确认发送')
  assert.equal(view().title,'已取消')
  assert.equal(sent.length,0)
})
test('voice confirmation requires a separate utterance, correct target, latest page and specific verb',async t=>{
  const {desk,say,touch,sent,view,stop}=await setup(t)
  await say('第二个')
  await say('发送，请确认发送。')
  for(const i of [0,-1,1,0])await touch(i)
  await desk.spoken('确认发送')
  assert.deepEqual(sent,[])
  await say('发送，确认一下结果。')
  await say('我还没有确认发送。')
  assert.equal(sent.length,0)
  await say('发送，'+'翻'.repeat(51))
  await say('确认发送')
  assert.equal(sent.length,0)
  await say('发送，'+'翻'.repeat(51))
  await say('下一页')
  assert.equal(view().tap,'confirm')
  await say('确认发送。')
  await say('确认发送。')
  assert.equal(view().title,'已启动')
  assert.deepEqual(sent,[{id:'session00001',text:'翻'.repeat(51)}])
  await say('停止任务')
  await say('确认发送')
  assert.equal(stop.length,0)
  await say('停止任务')
  await touch()
  await say('确认停止')
  assert.deepEqual(stop,[{id:'session00001',turnId:'turn1'}])
})
test('pending never survives expiry, cancellation, session changes, chat mode or shutdown',async t=>{
  const {desk,say,sent,advance,chat,view}=await setup(t)
  await say('第三个')
  await say('发送，执行一下')
  advance(31000)
  await say('确认发送')
  await say('发送，执行一下')
  await say('取消')
  await say('确认发送')
  await say('发送，执行一下')
  await say('换会话')
  await say('确认发送')
  await say('第一个')
  await say('发送，执行一下')
  await say('聊天啊。')
  assert.equal(desk.current,null)
  assert.deepEqual(chat,[{type:'clear',text:undefined}])
  await say('这是一句普通聊天')
  assert.equal(chat.at(-1).text,'这是一句普通聊天')
  await say('打开编程了。')
  assert.match(view().title,/选择会话/)
  await say('第二个')
  await say('发送，执行一下')
  desk.close()
  await say('确认发送')
  assert.equal(sent.length,0)
})
test('a confirmation that began before the preview can never approve it',async t=>{
  const {say,touch,desk,sent,view}=await setup(t)
  await touch()
  await say('选第二个')
  await touch()
  const previous=view().nonce
  await say('发送，做测试')
  await touch(-1)
  await touch()
  await touch()
  desk.speechStart(previous)
  await desk.spoken('确认发送')
  assert.equal(sent.length,0)
  assert.equal(desk.closed,false)
})
test('voice navigation works from history, help, preview and chat without leaking raw IDs or submitting',async t=>{
  const {desk,say,view,chat,sent,stop}=await setup(t)
  desk.rows[2].name='talk'
  await say('打开 Talk。')
  assert.equal(view().title,'talk')
  await say('查看详情')
  assert.match(view().line3,/会话 ID 末五位.*00002/)
  await say('返回')
  assert.equal(view().title,'talk')
  await say('切换到下一个绘画。')
  assert.equal(view().title,'实验4')
  await say('上一个会话')
  assert.equal(view().title,'talk')
  await say('不确定怎么办')
  assert.equal(view().title,'没听懂这句')
  assert.match(view().line1,/不确定怎么办/)
  await say('返回')
  assert.equal(view().title,'talk')
  for(const [i,phrase] of ['换一个会话','换一个绘画。','请帮我换个 session 吧','回到绘画列表','返回会话列表','换一个对话'].entries()){
    await say('第三个')
    await say(['查看进度','看回复','帮助','发送，检查结果','聊天','查看详情'][i])
    assert.doesNotMatch(JSON.stringify(view()),/#00002/)
    await say(phrase)
    assert.equal(view().title,i===3?'选择会话 · 未发送':'选择会话')
    assert.equal(desk.current,null)
    assert.equal(desk.pending,null)
    assert.equal(desk.inChat,false)
  }
  assert.deepEqual([sent,stop],[[],[]])
  assert.ok(chat.every(x=>x.type==='clear'))
})
test('duplicated names require a number, partial names do not switch the target',async t=>{
  const {desk,say,view}=await setup(t)
  desk.rows[1].name='talk'
  desk.rows[5].name='Talk'
  await say('打开 tal')
  assert.equal(desk.current,null)
  await say('打开 TALK')
  assert.equal(view().title,'有重名，请说编号')
  assert.equal(desk.current,null)
  await say('第六个')
  assert.equal(desk.current.id,'session00005')
})
test('a long running turn still shows the question and marks the previous final answer as older',async t=>{
  const {desk,say,view}=await setup(t)
  const calls=[]
  const client={async rpc(op,request){
    calls.push(op)
    if(op==='thread/read')return {thread:{id:request.threadId}}
    if(op==='thread/items/list')return {data:Array(200).fill({type:'commandExecution'})}
    assert.equal(request.itemsView,'summary')
    assert.equal(request.sortDirection,'desc')
    assert.equal(request.deferImages,true)
    const ask=text=>({type:'userMessage',content:[{type:'text',text}]})
    return {data:[
      {status:'inProgress',items:[ask('当前在处理什么？')]},
      {status:'completed',items:[ask('上一次提问'),{type:'agentMessage',phase:'final_answer',text:'上一次答复'}]}
    ]}
  }}
  desk.api.recent=nativeAccess({authorize(){},connection:async()=>client},'mock').recent
  await say('第三个')
  assert.deepEqual(calls,['thread/read','thread/turns/list'])
  assert.match(view().line1,/当前在处理什么？/)
  assert.match(view().line2,/上一轮回复.*上一次答复/)
  assert.equal(view().badge,'运行中')
  await say('看回复')
  assert.equal(view().line1,'上一次答复')
  assert.equal(view().badge,'上一轮回复')
  await say('上一条')
  assert.equal(view().line1,'上一次提问')
  assert.equal(view().badge,'上一轮提问')
  desk.api.recent=async()=>[]
  await say('看提问')
  assert.equal(view().title,'最近没有文字问答')
  desk.api.recent=async()=>{throw Error('unavailable')}
  await say('看提问')
  assert.equal(view().title,'读取失败，请重试')
})
test('recent history only includes text in the latest ten user messages and final answers',()=>{
  const rows=recentMessages([{item:{type:'reasoning',text:'private'}},{type:'commandExecution',text:'command'},
    {item:{type:'agentMessage',phase:'commentary',text:'work'}},
    {item:{type:'agentMessage',phase:'final_answer',text:'[结果](https://example.org)'}},
    {item:{type:'userMessage',content:[{type:'image',text:'hidden'},{type:'text',text:'帮我看看'}]}},
    ...Array.from({length:20},()=>({type:'agentMessage',text:'done'}))])
  assert.equal(rows.length,10)
  assert.deepEqual(rows.slice(0,2),[{role:'回复',text:'结果'},{role:'你',text:'帮我看看'}])
})
test('jump to a page without changing sessions or skipping a pending review',async t=>{
  const {desk,say,view,sent}=await setup(t)
  await say('第三页')
  assert.match(view().line1,/实验7/)
  assert.equal(desk.current,null)
  desk.api.recent=async()=>[{role:'回复',text:'开'.repeat(405)+'第十页'+'读'.repeat(1389)+'结尾'}]
  await say('第七个')
  await say('看回复')
  await say('翻到第十页')
  assert.match(view().line1,/第十页/)
  assert.match(view().badge,/10\/40/)
  await say('最后一页')
  assert.match(view().line3,/结尾/)
  await say('第41页')
  assert.match(view().action,/共有 40 页/)
  assert.equal(desk.current.id,'session00006')
  await say('发送，'+'读'.repeat(100))
  await say('最后一页')
  await say('确认发送')
  assert.deepEqual(sent,[])
})
