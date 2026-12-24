import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {createAgentMemoryModule} from 'qwen-audio-agent/agent-memory'
import {createVoiceMemory} from '../desk/memory.mjs'
import {tools} from '../desk/guide.mjs'
import {createInteraction} from '../desk/interaction.mjs'
import {simulatedSessions} from '../desk/lab/fixture.mjs'

function speaker(t,options={lab:true}){
  let now=0,id=0
  const memory=createVoiceMemory({...options,now:()=>now})
  t.after(()=>memory.close())
  return {memory,advance:ms=>{now+=ms},say:(tool,text,message='',seen=memory.visible())=>{
    now+=2000
    return memory.run({tool,text,message,seen,turnId:++id,guide:{recall:async(_,items)=>items[0].text},current:()=>true})
  }}
}

test('lab owners do not inherit gateway credentials or share memory across connections',async t=>{
  const a=speaker(t,{lab:true,env:{AGENT_MEMORY_PROVIDER:'memorax',MEMORAX_BASE_URL:'invalid'}})
  const b=speaker(t)
  assert.equal(a.memory.mode,'mock')
  assert.equal((await a.say('remember','记住雨伞在车里','雨伞在车里')).code,'memoryPreview')
  assert.equal((await a.say('confirm','确认保存。')).code,'memoryDone')
  assert.equal((await a.say('searchMemory','雨伞呢','雨伞')).note,'雨伞在车里')
  assert.equal((await b.say('searchMemory','雨伞呢','雨伞')).code,'memoryMissing')
  assert.equal((await a.say('forget','忘记雨伞','雨伞')).code,'memoryPreview')
  assert.equal(a.memory.control('确认保存',a.memory.visible()),'review')
  assert.equal((await a.say('confirm','确认删除')).code,'memoryDone')
  assert.equal((await a.say('searchMemory','雨伞呢','雨伞')).code,'memoryMissing')
})

test('only final, action-specific approval of a current preview may commit',async t=>{
  const a=speaker(t)
  assert.equal((await a.say('remember','记一下密码','密码是示例')).code,'clarify')
  assert.equal(a.memory.visible(),null)
  await a.say('remember','记住钥匙在书包里','钥匙在书包里')
  const first=a.memory.visible()
  for(const text of ['确认发送','嗯','确定保存？','好','可以','确认删除','确认保存，但是先别动']){
    assert.notEqual(a.memory.control(text,first),'confirm',text)
  }
  await a.say('remember','改为钥匙在车里','钥匙在车里')
  assert.equal((await a.say('confirm','确认保存','',first)).code,'clarify')
  a.advance(17000)
  assert.equal((await a.say('confirm','确认保存')).code,'clarify')
  assert.equal((await a.say('searchMemory','钥匙呢','钥匙')).code,'memoryMissing')
  assert.equal(createVoiceMemory({env:{}}),null)
  assert.throws(()=>createVoiceMemory({env:{AGENT_MEMORY_PROVIDER:'mock'}}))
  assert.throws(()=>createVoiceMemory({env:{AGENT_MEMORY_PROVIDER:'memorax'}}))
  for(const action of ['confirm','send','execute','stop'])assert.ok(!tools.includes(action))
})

test('Qwen Audio and a paired downstream session use the same authenticated owner over HTTP',async t=>{
  const key=randomUUID(),requests=[]
  const server=createServer(async(req,res)=>{
    let content=''
    for await(const part of req)content+=part
    const body=JSON.parse(content)
    requests.push({path:req.url,body,authorized:req.headers.authorization==='Token '+key})
    const added=requests.find(x=>x.path.endsWith('/add'))
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({status:'completed',data:added?[{user_id:body.user_id,fact_id:'f1',memory:added.body.messages[0].content}]:[]}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const url='http://127.0.0.1:'+server.address().port
  const profile='private_test_owner'
  const a=speaker(t,{env:{AGENT_MEMORY_PROVIDER:'memorax',MEMORAX_BASE_URL:url,MEMORAX_API_KEY:key,QWEN_AUDIO_AGENT_PERSONAL_OWNER_ID:profile}})
  const gateway=createAgentMemoryModule({config:{agentMemoryProvider:'memorax',memoraxBaseUrl:url,memoraxApiKey:key}})
  t.after(()=>gateway.close())
  await a.say('remember','记住我喜欢看书','我喜欢看书')
  assert.equal(requests.length,0)
  assert.equal((await a.say('confirm','确认保存')).code,'memoryDone')
  const items=await gateway.services.agentMemory.search({userId:profile,sessionId:randomUUID(),requestId:randomUUID()},'爱好')
  assert.equal(items[0].content,'我喜欢看书')
  assert.deepEqual(requests.map(x=>x.path),['/v1/memories/add','/v1/memories/search'])
  assert.ok(requests.every(x=>x.authorized&&x.body.user_id===profile))
})

test('memory and Codex drafts have separate approval domains, including cancellation',async t=>{
  let queue=Promise.resolve(),proposal,time=0,writes=0
  const api=simulatedSessions(),spoken=[],trace=[]
  api.send=()=>{writes++;throw Error('unexpected write')}
  const session=createInteraction({api,memory:createVoiceMemory({lab:true,now:()=>time}),
    guide:{plan:async()=>proposal,recall:async(_,items)=>items[0].text},now:()=>time,
    ears:{readyState:1,send:data=>spoken.push(JSON.parse(data))},observe:e=>trace.push(e),
    send:()=>{},close:()=>{},serial:fn=>{queue=queue.then(fn)}})
  t.after(()=>session.close())
  await session.open()
  async function say(text,tool='ignore',message=''){
    proposal={tool,message,target:'current'}
    time+=2000
    session.text(text)
    await queue
    await new Promise(resolve=>setImmediate(resolve))
    const last=spoken.at(-1)
    if(last?.type==='speak')session.receive('chat:'+JSON.stringify({serial:last.serial,done:true}))
    return trace.filter(x=>x.phase==='result').at(-1)?.code
  }
  await say('聊天')
  assert.equal(await say('请记住门卡在书架','remember','门卡在书架'),'memoryPreview')
  assert.equal(await say('确认保存'),'memoryDone')
  assert.equal(await say('门卡在哪里','searchMemory','门卡'),'memoryFound')
  await say('打开编程')
  await say('打开 mem2')
  assert.equal(await say('记住我喜欢喝茶','remember','我喜欢喝茶'),'memoryPreview')
  assert.equal(await say('可以'),'memoryPreview')
  assert.equal(await say('取消'),'memoryCancelled')
  await say('确认保存','confirm')
  assert.equal(await say('喜欢什么','searchMemory','喜欢'),'memoryMissing')
  await say('输入，测试一下')
  assert.equal(await say('帮我记住雨伞','remember','雨伞'),'clarify')
  await say('确认保存','ignore')
  assert.equal(writes,0)
})

test('Preview acknowledges once, polls under the same owner and reports unsupported deletion',{timeout:8000},async t=>{
  const requests=[]
  const polled=Promise.withResolvers()
  const server=createServer(async(req,res)=>{
    for await(const _part of req){} // consume the test body
    requests.push([req.url,req.headers['x-platform']])
    res.setHeader('content-type','application/json')
    if(req.url.endsWith('/add')){
      res.statusCode=202
      return res.end(JSON.stringify({status:'accepted',task_id:'test/task'}))
    }
    if(req.method==='GET'){
      polled.resolve()
      return res.end(JSON.stringify({status:'success'}))
    }
    res.statusCode=405
    res.end('{}')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const a=speaker(t,{env:{
    AGENT_MEMORY_PROVIDER:'memorax',MEMORAX_API_MODE:'preview',MEMORAX_PLATFORM:'test-platform',
    MEMORAX_BASE_URL:'http://127.0.0.1:'+server.address().port+'/v1',MEMORAX_API_KEY:randomUUID(),
    QWEN_AUDIO_AGENT_PERSONAL_OWNER_ID:'owner_one'
  }})
  await a.say('remember','记住我喜欢茶','我喜欢茶')
  const draft=a.memory.visible()
  const r=await a.say('confirm','确认保存')
  assert.equal(r.code,'memoryQueued')
  assert.doesNotMatch(r.note,/已保存/)
  assert.equal((await a.say('confirm','确认保存','',draft)).code,'clarify')
  await polled.promise
  await a.say('forget','忘掉茶','茶')
  const removed=await a.say('confirm','确认删除')
  assert.equal(removed.code,'unsupported')
  assert.match(removed.note,/仍在/)
  assert.deepEqual(requests,[
    ['/v1/memories/add','test-platform'],
    ['/v1/memories/add/status/test%2Ftask?user_id=owner_one','test-platform'],
    ['/v1/memories/forget','test-platform']
  ])
})

test('phone and glasses share a scoped owner without sharing the lab or another gateway',async t=>{
  const owners=[]
  const server=createServer(async(req,res)=>{
    let data=''
    for await(const part of req)data+=part
    const {user_id}=JSON.parse(data)
    owners.push(user_id)
    res.setHeader('content-type','application/json')
    const memories=user_id==='site-1_user_personal'?
      [{type:'summary',id:'one',content:'雨伞在车里',user_id}]:[]
    res.end(JSON.stringify({success:true,data:{status:'complete',memories}}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const env={AGENT_MEMORY_PROVIDER:'memorax',MEMORAX_API_MODE:'preview',MEMORAX_NAMESPACE:'site-1',
    MEMORAX_BASE_URL:'http://127.0.0.1:'+server.address().port,MEMORAX_API_KEY:randomUUID()}
  const gateway=createAgentMemoryModule({config:{agentMemoryProvider:'memorax',memoraxApiMode:'preview',
    memoraxBaseUrl:env.MEMORAX_BASE_URL,memoraxApiKey:env.MEMORAX_API_KEY,memoraxNamespace:env.MEMORAX_NAMESPACE}})
  t.after(()=>gateway.close())
  const ctx={userId:'user_personal',sessionId:randomUUID(),requestId:randomUUID()}
  const [item]=await gateway.services.agentMemory.search(ctx,'雨伞')
  assert.equal(item.content,'雨伞在车里')
  const query=a=>a.say('searchMemory','伞放哪了','雨伞')
  assert.equal((await query(speaker(t,{env}))).note,item.content)
  assert.equal((await query(speaker(t,{env:{...env,MEMORAX_NAMESPACE:'site-2'}}))).code,'memoryMissing')
  assert.equal((await query(speaker(t,{lab:true,env}))).code,'memoryMissing')
  assert.deepEqual(owners,['site-1_user_personal','site-1_user_personal','site-2_user_personal'])
})

test('a stalled memory server does not produce an invented answer or a false not-found',async t=>{
  const server=createServer(()=>{})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const a=speaker(t,{env:{AGENT_MEMORY_PROVIDER:'memorax',MEMORAX_API_KEY:randomUUID(),
    MEMORAX_BASE_URL:'http://127.0.0.1:'+server.address().port}})
  const result=await a.say('searchMemory','伞放哪了','雨伞')
  assert.equal(result.code,'memoryError')
  assert.doesNotMatch(result.note,/没有找到|书包|车里/)
})
