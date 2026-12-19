import {randomUUID} from 'node:crypto'
import {createAgentMemoryModule,draftReply} from 'qwen-audio-agent/agent-memory'
import {TurnTranscripts} from 'qwen-audio-agent/turn-transcripts'
import {command} from './actions.mjs'
import {scrub} from './guide.mjs'

export const memoryActions={remember:'拟保存记忆',forget:'拟删除记忆',searchMemory:'查询记忆',memoryInfo:'记忆设置'}
const reply=(code,note)=>({code,note})
const noService='没有接入长期记忆，只能参考这次连接里的近期对话。'
const secret=/配对码|验证码|密码|密钥|支付凭据|银行卡|私钥|口令|password|secret|token|api.?key|\[已隐藏\]|\[链接\]|确认发送|确认停止|确认执行/i

// The owner and endpoint are trusted deployment settings. Neither the
// recognizer nor the planning model can supply either of them.
export function createVoiceMemory({lab=false,env=process.env,now=Date.now}={}){
  const mode=lab?'mock':env.AGENT_MEMORY_PROVIDER?.trim().toLowerCase()||'off'
  if(mode==='off')return null
  if(!lab&&mode!=='memorax')throw Error('Paired memory requires the memorax provider')
  if(!lab&&env.QWEN_AUDIO_AGENT_IDENTITY_MODE==='browser')throw Error('Paired memory requires a personal gateway')
  const config={agentMemoryProvider:mode,agentMemoryAutoIngest:false,...(lab?{}:{
    memoraxBaseUrl:env.MEMORAX_BASE_URL,memoraxApiKey:env.MEMORAX_API_KEY,
    memoraxTlsServername:env.MEMORAX_TLS_SERVERNAME?.trim(),memoraxNamespace:env.MEMORAX_NAMESPACE?.trim(),
    memoraxApiMode:env.MEMORAX_API_MODE||'default',memoraxPlatform:env.MEMORAX_PLATFORM||'memory'
  })}
  const module=createAgentMemoryModule({config})
  const owner=lab?randomUUID():env.QWEN_AUDIO_AGENT_PERSONAL_OWNER_ID||'user_personal'
  const transcripts=new TurnTranscripts({maxTurns:1})
  const turns={turnGeneration:0,userSpeaking:false}
  const session=module.services.agentMemory.createSession({ownerId:owner,sessionId:'lingxi-'+randomUUID(),turns,transcripts,getFrontend:()=>null})
  let preview,query
  const label=lab?'模拟记忆':'长期记忆'
  const canUse=p=>p&&p===preview&&now()<p.expires&&session.pending===p.draft
  function cancel(){
    query?.abort()
    preview=null
    session.disconnect()
  }
  return {
    mode,
    info:lab?'网页使用独立的模拟记忆，重连会清空，不读取手机或眼镜的记忆。':'已配置 MemoraX。只在确认后保存或删除记忆。',
    visible:()=>canUse(preview)?preview:null,
    cancel,
    interrupt(){query?.abort();session.interrupt()},
    close(){cancel();session.close();return module.close()},
    control(text,seen){
      if(!canUse(seen))return null
      const s=command(text)
      if(/^(?:取消|算了|不用了|别记了|不要记|取消保存|取消删除|不要保存|不要删除)$/.test(s))return 'cancel'
      const approval=draftReply(seen.draft,text)?.action==='confirm'
      if(approval&&!/[?？]/.test(text)&&/^(?:确认|确定)(?:保存|记住|删除|忘掉)$/.test(s))return 'confirm'
      if(approval||/^(?:嗯+|确认.*|保存|删除|可以|好|好的|对)[呀啊吧吗]?$/.test(s))return 'review'
      return null
    },
    async run({tool,message,seen,text,turnId,guide,current}){
      const id=String(turnId)
      if(tool==='cancel'){cancel();return reply('memoryCancelled','已取消，没有更改记忆。')}
      if(tool==='review'||tool==='confirm'){
        if(!canUse(seen))return reply('clarify','记忆确认已过期，请重新说明。')
        if(tool==='review'||this.control(text,seen)!=='confirm')return reply('memoryPreview',seen.note)
      }else cancel()
      const action=tool==='searchMemory'?'search':tool
      const value=String(message||'').trim()
      if(action!=='confirm'&&(!value||secret.test(text)||secret.test(value)||scrub(value,100)!==value||value.length>80)){
        return reply('clarify','请简短说明要查找或更改的内容，避开密码等敏感信息。')
      }
      if(!current())return reply('interrupted','已取消。')
      turns.turnGeneration++
      turns.committedTurnId=id
      transcripts.record(id,text)
      session.input({turnId:id,turnGeneration:turns.turnGeneration,transcript:text})
      const op=action==='confirm'?{action}:action==='remember'?{action,content:value}:{action,query:value}
      if(action==='confirm')preview=null
      const controller=query=new AbortController()
      const timer=setTimeout(()=>{controller.abort();session.interrupt()},6000)
      try{
        const result=await session.handleTool(op,{turnId:id,isCurrent:current})
        if(result.status==='confirm_required'){
          const note=(action==='forget'?'删除与「'+value+'」相关的全部'+label+'？说「确认删除」或「取消」。':
            '将「'+value+'」存入'+label+'？说「确认保存」或「取消」。')
          preview={draft:session.pending,note,expires:now()+16000}
          return reply('memoryPreview',note)
        }
        if(['found','candidates'].includes(result.status)){
          const items=result.items.slice(0,5).map(v=>({text:scrub(v.content,400),time:v.time}))
          if(!current()||controller.signal.aborted)return reply('memoryError','未能核实记忆。')
          const answer=await guide.recall(text,items,controller.signal)
          return reply('memoryFound',answer)
        }
        if(result.status==='completed')return reply('memoryDone',label+(result.action==='forget'?'已删除。':'已保存。'))
        if(result.status==='accepted')return reply('memoryQueued','保存请求已受理，尚未确认完成。')
        if(result.status==='not_found')return reply('memoryMissing','没有找到相关记忆。')
        if(result.status==='skipped')return reply('memoryCancelled','本次没有保存。')
        if(result.status==='unsupported')return reply('unsupported','这个服务不支持删除，原记录仍在。')
        return reply('memoryError',action==='confirm'?'暂时无法确认是否完成，请先查询核实。':'未能查到结果，请稍后再试。')
      }catch{return reply('memoryError','暂时无法核实记忆结果。')}
      finally{clearTimeout(timer);if(query===controller)query=null}
    }
  }
}

export function memoryInfo(memory){return memory?.info||noService}
