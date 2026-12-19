import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as settle} from 'node:timers/promises'
import {createGuide} from '../desk/guide.mjs'
import {createInteraction} from '../desk/interaction.mjs'
import {simulatedSessions} from '../desk/lab/fixture.mjs'

async function build(t){
  let now=Date.now(),queue=Promise.resolve(),view,proposal
  const calls=[],output=[],trace=[],writes=[],controls=[]
  const api=simulatedSessions(()=>now)
  const guide={plan:async(text,context)=>{calls.push({text,context});return proposal},
    answer:async(text,context)=>{output.push({text,context});return '这是会话中的公开进展。'}}
  for(const method of ['send','stop']){
    const fn=api[method]
    api[method]=(...args)=>{writes.push([method,...args.slice(0,2)]);return fn(...args)}
  }
  const session=createInteraction({guide,api,now:()=>now,
    ears:{readyState:1,send:value=>controls.push(JSON.parse(value))},send:p=>{if(p.view)view=p.view},
    observe:e=>trace.push(e),close:()=>session.close(),serial:f=>{queue=queue.then(f)}})
  await session.open()
  t.after(()=>session.close())
  const say=async(text,tool,target='current',message='')=>{
    proposal={tool,target,message}
    now+=1900
    const n=trace.length
    session.text(text)
    await queue
    await settle()
    const cmd=controls.at(-1)
    if(cmd?.type==='speak')session.receive('chat:'+JSON.stringify({serial:cmd.serial,done:true}))
    const results=trace.slice(n).filter(e=>e.phase==='result')
    assert.equal(results.length,1,text)
    return results[0]
  }
  return {api,session,guide,say,view:()=>view,writes,trace,output,calls,controls,advance:n=>{now+=n}}
}

test('delegation, correction, acknowledgement and a distinct explicit send use the actual visible draft',async t=>{
  const x=await build(t)
  await x.say('去看下底下那个','open','last')
  assert.equal(x.view().title,'mem3')
  await x.say('替我问问第四组安排','draft','current','第四组何时安排？')
  await x.say('下一组也提一下','revise','current','第四组和第五组何时安排？')
  assert.equal(x.calls.at(-1).context.draft,'第四组何时安排？')
  assert.equal(x.calls.at(-1).context.current,'mem3')
  assert.equal(x.calls.at(-1).context.recent.at(-1).operation,'填写草稿 · mem3')
  await x.say('好，可以。','keep')
  await x.say('恢复草稿')
  assert.equal(x.view().draft.join(''),'第四组和第五组何时安排？')
  assert.equal(x.output.length,0)
  assert.deepEqual(x.writes,[])
  assert.equal((await x.say('发送')).code,'sent')
  assert.deepEqual(x.writes,[['send','simulation-6','第四组和第五组何时安排？']])
  assert.equal((await x.say('发送')).code,'noDraft')
  assert.equal(x.writes.length,1)
  assert.equal(x.calls.length,3)
})

test('the menu is a destination and last follows the displayed order after activity changes',async t=>{
  const x=await build(t)
  await x.say('帮我在最后一个会话问问','draft','last','结果呢？')
  await x.say('发送')
  await x.say('带我回到挑会话的地方','menu')
  assert.equal(x.view().entries.at(-1).name,'demo')
  await x.say('回退')
  assert.ok(x.view().listMode)
  await x.say('最末尾那一条呢','open','last')
  assert.equal(x.view().title,'demo')
  assert.doesNotMatch(JSON.stringify(x.calls.at(-1).context),/simulation-|结果呢|\/sample\//)
  await x.say('再替我看下录音的对话，概括一下','openAndAsk','1')
  assert.equal(x.output.at(-1).context.session.name,'talk')
  assert.equal(x.view().title,'talk')
  assert.equal(x.trace.filter(e=>e.tool==='openAndAsk').length,1)
})

test('clarification retains only an unconfirmed payload, and only within its deadline',async t=>{
  const x=await build(t)
  assert.equal((await x.say('请帮忙问一下什么时候能出结果','draft','current','预计何时出结果？')).code,'needTarget')
  assert.equal((await x.say('第二个','open','2')).code,'preview')
  assert.equal(x.view().draft.join(''),'预计何时出结果？')
  assert.equal(x.view().title,'train')
  await x.say('取消')
  assert.equal(x.view().title,'train')
  assert.ok(x.view().lines.some(l=>l.text.includes('训练')))
  await x.say('带我回到最开始挑会话的地方','menu')
  await x.say('请帮忙问一下什么时候能出结果','draft','current','预计何时出结果？')
  x.advance(31000)
  await x.say('第四个')
  assert.equal(x.view().title,'mem')
  assert.ok(!x.view().draftMode)
  assert.deepEqual(x.writes,[])
})

test('model suggestions cannot confirm, stop, invent a row or override quoted dictation',async t=>{
  const x=await build(t)
  await x.say('第三个')
  await x.say('我想在输入框里写“检查数据”','draft','current','额外内容')
  assert.equal(x.view().draft.join(''),'检查数据')
  await x.say('你替我处理吧','send','current','确认发送')
  await x.say('替我处理这件事','stop','current','确认停止')
  assert.deepEqual(x.writes,[])
  assert.equal(x.view().draft.join(''),'检查数据')
  await x.say('取消')
  assert.equal((await x.say('请帮我去不存在的会话里问一下','draft','82','你好')).code,'missing')
  assert.equal(x.view().title,'mem2')
  assert.equal((await x.say('发送')).code,'noDraft')
  assert.deepEqual(x.writes,[])
})

test('model schema excludes write capabilities and scrubs the request',async()=>{
  const requests=[]
  const guide=createGuide({key:'private',request:async(url,opts)=>{
    const body=JSON.parse(opts.body)
    requests.push(body)
    return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({tool:'send',target:'current',message:'发送'})}}]})}
  }})
  await assert.rejects(guide.plan('password=private-value',{sessions:[{number:2}]}))
  const schema=requests[0].response_format.json_schema.schema
  assert.ok(!schema.properties.tool.enum.some(t=>['send','stop','confirm','execute'].includes(t)))
  assert.ok(!schema.properties.target.enum.includes('3'))
  assert.doesNotMatch(requests[0].messages[1].content,/private-value/)
})

test('approval is a distinct turn and is never inferred from agreement, questions or mentions',async t=>{
  const x=await build(t)
  await x.say('打开 mem2')
  await x.say('输入，复查结果')
  for(const s of ['可以','可以发送？','他说可以发送','还不可以发送','可以发送吗？']){
    await x.say(s,'keep')
    assert.deepEqual(x.writes,[],s)
  }
  assert.equal((await x.say('可以发送。','ignore')).code,'sent')
  for(const s of ['我说可以发送。','发送呀！'])assert.match((await x.say(s)).detail,/未重发/)
  assert.equal(x.writes.length,1)
  assert.equal((await x.say('会对。')).code,'back')
  assert.ok(x.view().listMode)
  await x.say('打开 mem2')
  await x.say('输入，检查第二组')
  assert.equal((await x.say('可以呀。 可以发送了？')).code,'review')
  assert.equal((await x.say('可以呀。 可以发送了。')).code,'sent')
  assert.equal(x.writes.length,2)
})

test('create, locate, open, submit to and rename a simulated session without losing its messages',async t=>{
  const x=await build(t)
  const r=await x.say('多开个会话，叫 Sample 二','create','current','Sample 二')
  assert.equal(r.code,'created')
  const row=x.view().entries.find(e=>e.name==='Sample2')
  assert.ok(row)
  assert.match(r.answer,new RegExp('第 '+row.num+' 个'))
  assert.equal(x.view().entries.length,8)
  assert.equal((await x.say('列表里找不到呀','checkChange')).code,'checked')
  assert.equal((await x.say('新建一个 sample2','create','current','sample2')).code,'duplicate')
  assert.equal((await x.api.list()).length,8)
  await x.say('打开 Sample 二')
  assert.equal(x.view().title,'Sample2')
  assert.match(x.view().lines[0].text,/还没有消息/)
  await x.say('问一下什么时候交付','draft','current','什么时候交付？')
  assert.equal((await x.say('我说可以发送')).code,'sent')
  await x.say('回退')
  assert.ok(x.view().listMode)
  assert.equal((await x.say('把 Sample2 改名为晨星','rename',row.num,'晨星')).code,'renamed')
  assert.ok(x.view().entries.some(e=>e.name==='晨星'))
  assert.ok(!x.view().entries.some(e=>e.name==='Sample2'))
  await x.say('打开晨星')
  assert.ok(x.view().lines.some(l=>l.text.includes('什么时候交付')))
  assert.equal((await simulatedSessions().list()).length,7)
})

test('an absent name requires a follow-up and creating from a draft or a real adapter is blocked',async t=>{
  const x=await build(t)
  for(const fake of ['绘画','Nova','../abc','确认发送']){
    assert.equal((await x.say('新建绘画','create','current',fake)).code,'nameNeeded')
  }
  assert.equal((await x.say('那叫北辰吧','create','current','北辰')).code,'created')
  assert.equal(x.calls.at(-1).context.waitingForName,'create')
  await x.say('帮忙改个名','rename')
  assert.equal((await x.say('就用远山','rename','current','远山')).code,'renamed')
  await x.say('打开远山')
  await x.say('输入，保留这段话')
  assert.equal((await x.say('新建草地','create','current','草地')).code,'clarify')
  assert.equal(x.view().draft.join(''),'保留这段话')
  await x.say('取消发送')
  x.api.simulated=false
  assert.equal((await x.say('创建草地','create','current','草地')).code,'unsupported')
  assert.equal((await x.api.list()).length,8)
})

test('an unverified change cannot be reported as success even if a model claims it',async t=>{
  const x=await build(t)
  x.api.create=()=> 'simulation-0'
  assert.equal((await x.say('再加一个北辰','create','current','北辰')).code,'changeError')
  x.guide.answer=async()=> '可以，我帮你新建一个会话。'
  assert.match((await x.say('你能新建吗','ask')).answer,/没有执行/)
  assert.equal((await x.api.list()).length,7)
  assert.match((await x.say('长期记忆系统接进来了吗','ask')).answer,/没有接入/)
})

test('casual follow-ups receive dialogue context without session contents',async t=>{
  const x=await build(t)
  await x.say('讲个有意思的故事','converse')
  await x.say('然后呢','converse')
  await x.say('刚才的情节有点离谱','converse')
  const {context}=x.output.at(-1)
  assert.equal(context.previous.question,'然后呢')
  assert.equal(context.earlier.question,'讲个有意思的故事')
  assert.equal(context.sessions,undefined)
  assert.equal(context.messages,undefined)
  await x.say('打开 mem2')
  await x.say('有点意思','converse')
  assert.equal(x.output.at(-1).context.previous,undefined)
})

test('last visited follows identity through reorder, independently of its former position and the first row',async t=>{
  const x=await build(t)
  const what='刚才那个会话叫什么'
  assert.match((await x.say(what,'ask')).answer,/还没有/)
  await x.say('打开 mem3')
  await x.say('输入，检查')
  await x.say('发送')
  await x.say('回到会话目录','menu')
  const index=x.view().entries.find(e=>e.name==='mem3').num
  assert.notEqual(index,'7')
  assert.match((await x.say(what,'ask','1')).answer,new RegExp('mem3.*第 '+index+' 个'))
  assert.equal(x.calls.at(-1).context.previousSession.name,'mem3')
  assert.match((await x.say('上一次打开的会话排第几个','ask','previous')).answer,/mem3/)
  await x.say('请把上次访问的重新打开','open','previous')
  assert.equal(x.view().title,'mem3')
})

test('a breath does not cancel a read, but another command or an interrupted draft cannot act late',async t=>{
  for(const [tool,noise,expected] of [['open','嘶。','mem3'],['open','返回',null],['draft','嘶。',null]]){
    const x=await build(t)
    let release
    x.guide.plan=async text=>text==='嘶。'?{tool:'ignore',target:'current',message:''}:new Promise(r=>release=r)
    x.session.receive('start')
    x.session.receive('text:请去最末尾那个看看')
    await settle()
    x.session.receive('start')
    x.session.receive('text:'+noise)
    release({tool,target:'last',message:'测试'})
    await settle()
    assert.equal(x.view().listMode?null:x.view().title,expected)
    assert.deepEqual(x.writes,[])
  }
})
