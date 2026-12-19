// Run beside the deployed Qwen Audio module. The injected transport is entirely in memory.
import {NativeCodexSessions} from 'qwen-audio-agent/native-codex-sessions'
import {VoiceDesk} from './actions.mjs'
import {LiveDesk} from './live.mjs'
import {nativeAccess} from './native.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {EventEmitter} from 'node:events'
import assert from 'node:assert/strict'
import test from 'node:test'

for(const Desk of [VoiceDesk,LiveDesk])for(const initial of ['active','idle']){
  test(Desk.name+' submits once when the thread is '+initial,async t=>{
    let state=initial,time=0,view,starts=0,writes=0
    const threadId='test-thread'
    const dir=mkdtempSync(join(tmpdir(),'test-queue-'))
    const client=Object.assign(new EventEmitter(),{
      async connect(){},close(){},
      async rpc(method,p){
        if(method==='thread/loaded/list')return {data:[threadId]}
        assert.equal(p.threadId,threadId)
        switch(method){
          case 'thread/read':return {thread:{id:threadId,name:'演示',cwd:'/fake',status:{type:state}}}
          case 'thread/turns/list':return {data:[]}
          case 'thread/resume':return {}
          case 'thread/queue/add':
            assert.equal(p.input[0].text,'汇报测试结果。')
            writes++
            return {queuedSubmission:{id:'fake'}}
          case 'thread/queue/list':return {data:[{id:'fake'}]}
          case 'thread/queue/start':
            assert.equal(p.queuedSubmissionId,'fake')
            assert.equal(state,'idle')
            starts++
            return {}
          default:throw Error(method)
        }
      }
    })
    const ownerId='fake'
    const service=new NativeCodexSessions({socketPath:join(dir,'none'),paneSocket:join(dir,'none'),
      stateDirectory:dir,ownerId,connectionFactory:()=>client})
    const desk=new Desk({api:nativeAccess(service,ownerId),publish:v=>view=v,now:()=>time})
    t.after(()=>{desk.close();service.close();rmSync(dir,{recursive:true,force:true})})
    await desk.open()
    await desk.spoken('选第一个')
    await desk.spoken('发送，汇报测试结果。')
    const nonce=view.nonce
    assert.equal(writes,0)
    time=1200
    await desk.gesture({nonce})
    if(Desk===LiveDesk){
      assert.equal(writes,0)
      desk.speechStart()
      await desk.spoken('确认发送')
      desk.speechStart()
      await desk.spoken('确认发送')
    }
    await desk.gesture({nonce})
    assert.equal(writes,1)
    if(initial==='active'){
      assert.equal(view.title,'已排队')
      assert.equal(starts,0)
      state='idle'
      await service.startQueued(threadId)
    }else assert.equal(view.title,'已启动')
    assert.equal(starts,1)
    assert.equal(service.pending(threadId).length,0)
  })
}
