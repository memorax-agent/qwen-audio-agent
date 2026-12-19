import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,existsSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {VoiceDesk} from '../desk/actions.mjs'
import {nativeAccess} from '../desk/native.mjs'
import {Pairing,digits} from '../desk/pair.mjs'

function temp(t){
  const dir=mkdtempSync(join(tmpdir(),'lingxi-fake-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
test('single-use spoken digits bind one installation, including after restart',t=>{
  const dir=temp(t),one='a'.repeat(64),other='b'.repeat(64)
  writeFileSync(join(dir,'pin'),'38121967')
  const pairing=new Pairing(dir)
  assert.equal(pairing.check(one),'pair')
  assert.equal(digits('配对码是 三，８幺两一九六七。'),'38121967')
  assert.equal(pairing.check(one,'我说三八一二一九六七'),'retry')
  assert.equal(pairing.check(one,'三八一二一九六七。'),'ok')
  assert.equal(existsSync(join(dir,'pin')),false)
  assert.equal(new Pairing(dir).check(one),'ok')
  assert.equal(new Pairing(dir).check(other,'38121967'),'denied')
})
test('five failures lock pairing across installs and restarts',t=>{
  const dir=temp(t)
  for(let i=0;i<5;i++)assert.equal(new Pairing(dir).check('c'.repeat(64),'00'),i<4?'retry':'locked')
  assert.equal(new Pairing(dir).check('d'.repeat(64)),'locked')
})
function fixture(t){
  const records=[],threads=['abc11111','def22222'].map((id,i)=>({id,name:'项目 '+i,cwd:'/same',updatedAt:2-i}))
  const api={
    list:async()=>threads.map(s=>({...s})),
    async send(id,text,requestId){records.push({id,text,requestId});return {status:'started'}},
    async status(){return {turnId:'turn1',running:true}},
    async stop(id,turnId){records.push({id,turnId});return true}
  }
  let view,clock=123456
  const desk=new VoiceDesk({api,now:()=>clock,publish:v=>view=v,end:()=>desk.close()})
  t.after(()=>desk.close())
  return {desk,api,threads,records,view:()=>view,advance:(ms=1000)=>clock+=ms,
    tap:(nonce=view.nonce,dir=0)=>desk.gesture({nonce,dir}),say:s=>desk.spoken(s)}
}
test('the spoken ordinal stays bound to the selected ID when the list changes order',async t=>{
  const {desk,threads,records,say,tap,view,advance}=fixture(t)
  await desk.open()
  await say('选择第二个。')
  await say('发送，检查一下单元测试。')
  assert.match(view().badge,/2 .*#22222/)
  const token=view().nonce
  threads[1].updatedAt=45
  threads.reverse()
  await tap()
  assert.equal(records.length,0)
  advance()
  await Promise.all([tap(token),tap(token)])
  assert.equal(records.length,1)
  assert.equal(records[0].id,'def22222')
  assert.equal(records[0].text,'检查一下单元测试。')
  assert.match(records[0].requestId,/^[0-9a-f-]{36}$/)
  assert.equal(view().title,'已启动')
})
test('speech, swipe, expiry, close and permission words cannot confirm',async t=>{
  const {desk,records,say,tap,view,advance}=fixture(t)
  await desk.open()
  await tap()
  for(const op of [()=>say('确认发送'),()=>say('取消'),()=>say('允许执行'),()=>desk.speechStart(),
    ()=>tap(view().nonce,-1),()=>advance(31000),()=>desk.close()]){
    await say('发送，请给出计划')
    const token=view().nonce
    advance()
    await op()
    await tap(token)
    assert.equal(records.length,0)
  }
})
test('no truncation or submission until the final page is confirmed',async t=>{
  const {desk,records,say,tap,view,advance}=fixture(t)
  await desk.open()
  await say('选择第一个')
  await say('发送'+ '读'.repeat(181))
  assert.equal(view().title,'请分成短指令')
  const text='读'.repeat(44)+'🔍测'
  await say('发送：'+text)
  assert.equal(view().tap,'more')
  const token=view().nonce
  advance()
  await tap()
  assert.equal(view().line1,'测')
  assert.equal(view().tap,'confirm')
  advance()
  await tap(token)
  assert.equal(records.length,0)
  await tap()
  assert.equal(records[0].text,text)
})
test('refuse changed targets, closing while checking the list prevents submission',async t=>{
  const {desk,api,threads,records,say,tap,view,advance}=fixture(t)
  await desk.open()
  await say('下一个')
  await tap()
  assert.match(view().line1,/22222/)
  await say('发送，查看进度')
  threads[1].cwd='/another'
  advance()
  await tap()
  assert.equal(view().title,'会话已变化')
  await say('切换会话')
  await tap()
  await say('发送，查看进度')
  advance()
  const deferred=Promise.withResolvers()
  api.list=()=>deferred.promise
  const result=tap()
  desk.close()
  deferred.resolve(threads)
  await result
  assert.deepEqual(records,[])
})
test('status, permission, paged answer and interruption are distinct operations',async t=>{
  const {desk,api,records,say,tap,view,advance}=fixture(t)
  await desk.open()
  await say('选二')
  api.status=async()=>({running:false,reply:'页'.repeat(45)+'最后',status:'已完成'})
  await say('查看回复')
  assert.equal(view().badge,'1/2')
  await say('下一页')
  assert.equal(view().line1,'最后')
  await tap()
  await say('停止任务')
  assert.equal(view().title,'没有运行中任务')
  api.status=async()=>({running:true,reply:'先前的结果',queued:1})
  await say('查看回复')
  assert.equal(view().title,'指令仍在排队')
  await say('查看进度')
  assert.equal(view().title,'指令排队中')
  api.status=async()=>({running:true,turnId:'current',permission:true})
  await say('查看进度')
  assert.equal(view().title,'等待授权')
  await say('停止任务')
  assert.equal(records.length,0)
  advance()
  await tap()
  assert.deepEqual(records,[{id:'def22222',turnId:'current'}])
})
test('the adapter returns only the latest completed answer and stops only the reviewed turn',async()=>{
  const calls=[]
  let turn={id:'new',status:'completed'}
  const client={async rpc(method,body){
    if(method==='thread/turns/list')return {data:[turn]}
    calls.push({method,body})
  }}
  const adapter=nativeAccess({
    authorize:identity=>assert.equal(identity.ownerId,'owner'),
    async execute(id,op){assert.equal(op,'attach')},
    async requireThread(){return {client}},
    async history(){return {turn,permissions:[],items:[
      {turnId:'old',item:{type:'agentMessage',phase:'final_answer',text:'older'}},
      {turnId:'new',item:{type:'agentMessage',phase:'commentary',text:'partial'}},
      {turnId:'new',item:{type:'commandExecution',text:'cmd'}},
      {turnId:'new',item:{type:'agentMessage',phase:'final_answer',text:'[结果](https://example.org)'}}
    ]}}
  },'owner')
  assert.equal((await adapter.status('x')).reply,'结果')
  turn={id:'new',status:'inProgress'}
  assert.equal((await adapter.status('x')).reply,'')
  assert.equal(await adapter.stop('x','old',()=>true),false)
  assert.equal(await adapter.stop('x','new',()=>false),false)
  assert.equal(await adapter.stop('x','new',()=>true),true)
  assert.deepEqual(calls,[{method:'turn/interrupt',body:{threadId:'x',turnId:'new'}}])
  await assert.rejects(adapter.send('x','anything','req',()=>false),/closed/)
})
