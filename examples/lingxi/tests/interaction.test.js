import assert from 'node:assert/strict'
import test from 'node:test'
import {createInteraction} from '../desk/interaction.mjs'
import {simulatedSessions} from '../desk/lab/fixture.mjs'
import {framer} from '../desk/lab/audio.js'

async function setup(t,options={}){
  let clock=1797490000000,ops=Promise.resolve()
  const events=[],sent=[],commands=[]
  const now=()=>clock,api=simulatedSessions(now)
  const session=createInteraction({api,now,
    guide:{interpret:async()=>({action:'open',target:'不存在'}),find:async()=>[]},
    serial(fn){ops=ops.then(fn)},observe:e=>events.push(e),
    ears:{readyState:1,send:x=>commands.push(JSON.parse(x))},send:x=>sent.push(x),
    close:()=>session.close(),...options})
  await session.open()
  t.after(()=>session.close())
  const results=()=>events.filter(e=>e.phase==='result')
  const wait=async()=>{await ops;return results().at(-1)}
  const text=s=>{clock+=1000;assert.ok(session.text(s));return wait()}
  const receive=(...messages)=>{for(const m of messages)session.receive(m,'sample');return wait()}
  return {session,api,sent,commands,events,results,text,receive,wait,advance:n=>clock+=n}
}

test('speech, empty output, feedback, and recovery each have one correlated result',async t=>{
  const x=await setup(t)
  assert.ok(x.commands[0].names.includes('mem2'))
  x.session.receive('start')
  await x.wait()
  x.session.receive('partial:看看')
  assert.equal(x.session.text('下一页'),false)
  assert.equal((await x.receive('quiet')).code,'empty')
  assert.equal((await x.receive('start','text:  ')).code,'empty')
  assert.equal((await x.receive('start','start','text:我先去拿杯水。')).code,'ignored')
  assert.deepEqual(x.results().map(r=>r.code),['empty','empty','interrupted','ignored'])
  const r=await x.receive('start','navigation:["看看 Mamto 这个绘画","看看 mem2 这个会话"]')
  assert.equal(r.code,'assisted')
  assert.equal(r.target,'mem2')
  assert.equal(r.source,'sample')
  const phases=x.events.filter(e=>e.id===r.id)
  assert.deepEqual(phases.map(e=>e.phase),['speech','transcript','result'])
  assert.match(phases[1].text,/Mamto/)
  assert.match(phases[1].suggestion,/mem2/)
  assert.equal((await x.text('回退')).target,'')
  assert.ok(x.sent.filter(p=>p.view).every(p=>!p.view.nonce&&p.view.tap==='ignore'))
})

test('semantic and literal misses preserve the previous conversation and back stack',async t=>{
  const x=await setup(t)
  assert.equal((await x.text('看看空闲的第一个会话')).target,'mem2')
  for(const phrase of ['打开 zzz27 这个会话','打开速龙九十九这个绘画。','看看不存在的会话']){
    const r=await x.text(phrase)
    assert.equal(r.code,'missing',phrase)
    assert.equal(r.target,'mem2')
    assert.equal(r.screen,'mem2')
    assert.ok(x.sent.at(-1).view.chatMode)
  }
  assert.equal((await x.text('回退')).target,'')
  assert.ok(x.sent.at(-1).view.listMode)
})
test('read failure, guide failure, and background conversation remain distinct',async t=>{
  const api=simulatedSessions()
  api.recent=async()=>{throw Error()}
  const x=await setup(t,{api,guide:{interpret:async()=>{throw Error()}}})
  assert.equal((await x.text('打开 mem2')).code,'readError')
  assert.equal((await x.text('打开速龙九十九这个绘画')).code,'guideError')
  assert.equal((await x.text('我先去倒杯水。')).code,'ignored')
})
test('only a new explicit confirmation can change an isolated fixture',async t=>{
  const x=await setup(t),y=await setup(t)
  await x.text('打开 mem2')
  const first=(await x.api.recent('simulation-1'))[1].text
  assert.equal((await x.text('输入检查代码')).code,'preview')
  x.advance(1000)
  await x.receive('text:确认发送')
  assert.equal((await x.api.recent('simulation-1'))[1].text,first)
  await x.text('打开 mem2')
  await x.text('输入检查代码')
  await x.text('确认发送')
  assert.equal((await x.api.recent('simulation-1'))[1].text,'检查代码')
  assert.equal((await y.api.recent('simulation-1'))[1].text,first)
})
test('chat barge-in drops stale responses and reports time to first audio',async t=>{
  const x=await setup(t)
  await x.text('聊天')
  await x.text('你好')
  const serial=x.commands.at(-1).serial
  x.advance(350)
  await x.receive('chat:'+JSON.stringify({serial,audio:'ABCD'}))
  assert.equal(x.events.at(-1).phase,'audio')
  assert.equal(x.events.at(-1).ms,350)
  await x.receive('start','chat:'+JSON.stringify({serial,answer:'迟到的回答'}),'text:打开编程')
  assert.ok(x.results().some(r=>r.code==='interrupted'))
  assert.equal(x.sent.filter(p=>p.type==='audio.delta').length,1)
  assert.ok(x.sent.at(-1).view.listMode)
})
test('common microphone rates produce exactly 25 frames per second without boundary loss',()=>{
  for(const rate of [16000,44100,48000]){
    const out=[],f=framer(rate,data=>out.push(data))
    const input=new Float32Array(rate).fill(.5)
    for(let i=0;i<rate;i+=1024)f.put(input.subarray(i,i+1024))
    f.flush()
    assert.equal(out.length,25)
    assert.ok(out.every(frame=>frame.byteLength===1280&&frame.every(x=>Math.abs(x-16384)<=1)))
  }
})
