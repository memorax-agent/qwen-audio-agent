import {readable} from './markdown.mjs'

// Only conversation text can reach the glasses. Never expose reasoning or tool output.
export function recentMessages(entries){
  const messages=[]
  for(const row of entries){
    const item=row.item||row
    let role,text
    if(item.type==='userMessage'){
      role='你'
      text=(item.content||[]).filter(p=>p.type==='text').map(p=>p.text).join(' ')
    }else if(item.type==='agentMessage'&&(!item.phase||['final_answer','finalAnswer'].includes(item.phase))){
      role='回复'
      text=item.text
    }
    if(typeof text!=='string'||!text.trim())continue
    text=readable(text)
    const at=row.startedAtMs??item.startedAtMs
    messages.push({role,text,...(at>0?{at}:{})})
    if(messages.length===10)break
  }
  return messages
}

// Adapter to Qwen Audio's host sessions. Never take over the phone's audio lease.
export function nativeAccess(service,ownerId,sessionTitle=t=>t.panes?.map(p=>p.session).join(' / ')||t.name){
  const identity={ownerId}
  const attach=id=>service.execute(id,'attach',{},identity)
  async function latest(id){
    const {client}=await service.requireThread(id)
    const page=await client.rpc('thread/turns/list',{threadId:id,limit:1,sortDirection:'desc',itemsView:'summary'})
    return {client,turn:page.data?.[0]}
  }
  async function visibleThread(id){
    service.authorize(identity)
    const client=await service.connection()
    const {thread}=await client.rpc('thread/read',{threadId:id,includeTurns:false})
    if(thread.id!==id||thread.parentThreadId||thread.canAcceptDirectInput===false)throw Error('unavailable')
    return {client,thread}
  }
  async function readTurns(id,limit){
    const {client,thread}=await visibleThread(id)
    const {data}=await client.rpc('thread/turns/list',{
      threadId:id,limit,sortDirection:'desc',itemsView:'summary',deferImages:true
    })
    const messages=data.flatMap((turn,round)=>recentMessages(turn.items.slice().reverse())
      .map(message=>{
        const fallback=message.role==='你'?turn.startedAt:turn.completedAt
        return {...message,...(!message.at&&fallback?{at:fallback*1000}:{}),round,status:turn.status}
      })).slice(0,10)
    // Only the assistant's visible progress message, never command output or reasoning.
    if(data[0]?.status==='inProgress'){
      const update=data[0].items.findLast(item=>item.type==='agentMessage'&&item.phase==='commentary'&&typeof item.text==='string')
      const question=messages.find(m=>m.round===0&&m.role==='你')
      if(question&&update)question.update=readable(update.text,600)
      if(question&&update?.startedAtMs)question.updateAt=update.startedAtMs
    }
    return {thread,messages,turn:data[0]}
  }
  return {
    async list(){return (await service.list(identity)).sessions.map(t=>({...t,display:sessionTitle(t)}))},
    async latest(id){return (await readTurns(id,1)).messages},
    async recent(id){
      return (await readTurns(id,10)).messages
    },
    async topic(id){
      const {messages}=await readTurns(id,3)
      return messages.filter(m=>m.role==='你').map(m=>m.text.slice(0,24)).join(' ')
    },
    async progress(id){
      // Checking progress does not attach, resume a terminal or read tool payloads.
      const {thread,messages,turn}=await readTurns(id,1)
      const running=turn?.status==='inProgress'
      const permission=thread.status?.activeFlags?.includes('waitingOnApproval')||
        [...service.permissions.values()].some(p=>p.params?.threadId===id)
      const queued=service.pending(id).length
      const status=permission?'等待授权':queued?'指令排队中':running?'运行中':
        ({completed:'已完成',failed:'运行失败',interrupted:'已中断'})[turn?.status]||'空闲'
      return {status,running,permission,queued,question:messages.find(m=>m.role==='你')?.text||'',
        answer:turn?.status==='completed'?messages.find(m=>m.role==='回复')?.text||'':''}
    },
    async status(id){
      await attach(id)
      const snap=await service.history(id,undefined,identity)
      const row=snap.items.find(({item,turnId})=>item.type==='agentMessage'&&
        (!item.phase||item.phase==='final_answer'||item.phase==='finalAnswer')&&
        turnId===snap.turn?.id&&typeof item.text==='string')
      return {running:snap.turn?.status==='inProgress',turnId:snap.turn?.id,queued:snap.queued?.length||0,
        permission:!!snap.permissions?.length,
        status:({completed:'已完成',failed:'运行失败',interrupted:'已中断'})[snap.turn?.status]||'空闲',
        reply:snap.turn?.status==='completed'&&row?.item.text ?
          row.item.text.replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').slice(0,1800):''}
    },
    async send(id,text,requestId,live){
      await attach(id)
      if(!live())throw Error('closed')
      return service.execute(id,'send',{text,requestId},identity)
    },
    async stop(id,turnId,live){
      service.authorize(identity)
      const {client,turn}=await latest(id)
      if(!live()||!turnId||turn?.id!==turnId||turn.status!=='inProgress')return false
      // Interrupt the exact confirmed turn. Do not delete any queued messages.
      await client.rpc('turn/interrupt',{threadId:id,turnId})
      return true
    }
  }
}
