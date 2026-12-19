import {memoryInfo} from './memory.mjs'
import {MobileDesk} from './mobile.mjs'
import {Assistant,directControl,acknowledgement} from './assistant.mjs'
import {questionIntent,resolveQuestion,safeAnswer,dictation} from './questions.mjs'
import {command} from './actions.mjs'

const navigation=new Set(['menu','back','open','showReply','progress','details','previousPage','nextPage','olderTurn','newerTurn'])
const breath=text=>/^(?:嘶|嗯|唔|呃|啊|哦|额|哎|噢)*$/.test(command(text))

// Shared, already authenticated V9 conversation. Only a final ASR result or a
// deliberate text test enters the command handler. Observers never act on it.
export function createInteraction({api,guide,memory,ears,serial,send,close,observe=()=>{},now=Date.now}){
  const assistant=new Assistant()
  let counter=0,active,reply,sequence=0,lastNames='[]',disposed=false,decision
  let spoken=true,lastAnswer,lastQuestion,playback=false,lastHeard='',classification
  function emit(turn,phase,extra={}){
    if(phase==='result'&&turn?.text&&!turn.memory&&!disposed)assistant.remember(desk,turn.text,extra.code,turn.operation)
    if(turn&&!disposed)observe({id:turn.id,source:turn.source,phase,ms:now()-turn.at,...extra})
  }
  function chat(type,text){
    if(type!=='chat'&&reply){
      reply.controller?.abort()
      emit(reply,'result',reply.noteCode&&reply.answer?
        {code:reply.noteCode,answer:reply.answer,...screen()}:{code:'interrupted',...screen()})
      reply=null
    }
    if(ears.readyState===1)ears.send(JSON.stringify({type,text,serial:++sequence}))
  }
  function publish(view){
    if(disposed)return
    const names=desk.sessionNames(),key=JSON.stringify(names)
    if(key!==lastNames&&ears.readyState===1){
      ears.send(JSON.stringify({type:'names',names}))
      lastNames=key
    }
    send({type:'view',view:{...view,tap:'ignore',nonce:undefined}})
  }
  const desk=new MobileDesk({api,guide,chat,publish,now,end:()=>close('end'),
    isQuestion:text=>intent(text),
    decide:(code,detail)=>{decision={code,detail}}})
  desk.memoryEnabled=!!memory
  desk.memoryInfo=memoryInfo(memory)
  function locationKey(){
    return JSON.stringify([desk.current?.id,desk.inChat,desk.index,desk.message,desk.page,desk.lastView?.title])
  }
  function previous(item=lastAnswer){
    if(item?.key===locationKey()&&now()-item.at<90000)return item
  }
  function intent(text){return questionIntent(text,desk,!!previous())}
  function screen(){
    return {screen:desk.lastView?.title||'',target:desk.current?.display||'',mode:desk.inChat?'chat':'desk'}
  }
  function conclude(code,extra={}){
    const turn=reply
    if(!turn)return
    reply=null
    emit(turn,'result',{code,...screen(),...extra})
  }
  // Answer generation never occupies the command queue. A new speech onset
  // invalidates both unfinished inference and audio already queued for playback.
  async function answer(turn,text,kind,finalAt){
    if(turn.id!==counter)return emit(turn,'result',{code:'interrupted'})
    if(kind==='stopSpeech'||kind==='mute'||kind==='unmute'){
      if(kind!=='stopSpeech')spoken=kind==='unmute'
      const detail=kind==='stopSpeech'?'已停止播报':spoken?'已开启语音回答':'已切换为文字回答'
      if(desk.inChat)desk.answer({answer:detail})
      else desk.showAnswer(text,detail,'回答设置')
      return emit(turn,'result',{code:'voiceControl',detail,...screen()})
    }
    const controller=new AbortController()
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(7000)])
    reply=turn
    Object.assign(turn,{controller,question:true})
    const prior=previous()
    // A correction such as “我是让你问 Codex” can arrive before the answer.
    // Remember what was asked independently of TTS or inference completion.
    if(kind==='ask')lastQuestion={key:locationKey(),at:now(),question:text,kind}
    desk.showAnswer(text)
    emit(turn,'chat',{routeMs:now()-finalAt,question:true})
    try{
      const scope={index:turn.answerIndex,conversation:turn.conversation}
      const result=turn.note||await Promise.race([resolveQuestion({desk,text,kind,prior,guide,signal,scope,lastHeard:turn.lastHeard}),
        new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))])
      if(disposed||reply!==turn||controller.signal.aborted)return
      const value=safeAnswer(result)
      turn.answer=value
      if(!turn.note&&kind!=='repeat'){
        const earlier=prior&&prior.targetId===scope.targetId?{question:prior.question,answer:prior.answer,at:prior.at}:null
        lastAnswer={key:locationKey(),at:now(),kind,question:text,answer:value,targetId:scope.targetId,earlier}
      }
      if(desk.inChat)desk.answer({answer:value})
      else desk.showAnswer(text,value,spoken?'语音问答':'文字问答',turn.inline)
      emit(turn,'answer',{answer:value})
      if(!spoken)return conclude(turn.noteCode||'textAnswer',{answer:value})
      if(ears.readyState!==1)throw Error('voice unavailable')
      playback=true
      ears.send(JSON.stringify({type:'speak',text:value,serial:++sequence}))
    }catch{
      if(disposed||reply!==turn)return
      desk.showAnswer(text,turn.answer||'暂时无法回答，可以重问。',turn.answer?'播报失败':'问答失败')
      conclude(turn.answer?'voiceError':'guideError',{answer:turn.answer})
    }
  }
  function start(source,observed=true){
    const interruptedReview=!!classification&&desk.pending?.kind==='send'
    // A raw VAD onset can be a breath. Allow read-only navigation to
    // finish until actual speech supersedes it. Reviews always fail closed.
    if(interruptedReview||desk.heldDraft)classification?.abort()
    if(active)emit(active,'result',{code:'interrupted'})
    memory?.interrupt()
    const turn={id:++counter,at:now(),source,seen:observed?memory?.visible():null}
    active=turn
    emit(turn,'speech')
    if(desk.inChat||reply||playback){
      desk.interruptLookup()
      send({type:'hearing'})
      chat('interrupt')
      playback=false
      send({type:'playback.clear'})
    }
    // A final without its own onset may navigate, but cannot approve a
    // preview that happened to appear while the recognizer was running.
    const visible=observed&&!interruptedReview?desk.nonce:null
    serial(()=>desk.speechStart(visible))
  }
  function empty(){
    if(!active)return
    const turn=active
    active=null
    serial(()=>{if(!disposed)desk.partial(null)})
    emit(turn,'result',{code:'empty'})
  }
  function finish(text,suggestion='',source='voice'){
    if(!active)start(source,false)
    if(!text.trim())return empty()
    const turn=active
    active=null
    const finalAt=now()
    turn.text=text
    if(!breath(text))classification?.abort()
    emit(turn,'transcript',{text,suggestion})
    if(desk.directed(text)||intent(text))desk.interruptLookup()
    serial(async()=>{
      if(disposed)return
      const natural=turn.source!=='button'
      const draft=natural&&dictation(text,desk,lastQuestion&&previous(lastQuestion))
      let kind=natural&&!draft&&intent(text)
      let plan
      const waiting=assistant.waitingForTarget(desk)
      const control=natural&&!desk.locked&&!desk.pending&&!desk.heldDraft&&memory?.control(text,turn.seen)
      if(control){
        plan={tool:control,memory:true,operation:control==='confirm'?'确认记忆操作':control==='cancel'?'取消记忆操作':'核对记忆'}
        turn.operation=plan.operation
        emit(turn,'operation',{operation:plan.operation,tool:plan.tool})
      }else if(natural&&acknowledgement(text,desk)){
        plan={tool:'keep',operation:'保留草稿'}
        turn.operation=plan.operation
        emit(turn,'operation',{operation:plan.operation,tool:plan.tool})
      }else if(natural&&!draft&&guide?.plan&&(!directControl(text,desk,kind,suggestion)||
          waiting&&!desk.locked&&!desk.inChat&&!desk.pending&&/第|个|号|会话|对话|^[0-9]+$/.test(text))){
        if(turn.id!==counter)return emit(turn,'result',{code:'interrupted',...screen()})
        const controller=classification=new AbortController()
        try{
          const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(4700)])
          plan=await assistant.plan(desk,guide,text,previous(),signal)
        }catch{
          if(!controller.signal.aborted&&!kind&&!desk.directed(text)){
            plan={tool:'clarify',operation:'理解失败',noteCode:'guideError',note:'暂时没能理解，可以换个说法再试一次。'}
          }
        }finally{if(classification===controller)classification=null}
        if(disposed||controller.signal.aborted||turn.id!==counter&&!navigation.has(plan?.tool))return emit(turn,'result',{code:'interrupted',...screen()})
        if(plan){
          turn.operation=plan.operation
          turn.answerIndex=plan.answerIndex
          emit(turn,'operation',{operation:plan.operation,tool:plan.tool})
          if(plan.manage){
            const receipt=await assistant.applyChange(desk,plan)
            if(disposed)return
            if(turn.id!==counter)return emit(turn,'result',{code:receipt.code,answer:receipt.note,...screen()})
            Object.assign(plan,receipt)
            turn.inline=receipt.inline
            lastAnswer=lastQuestion=null
          }
          if(plan.note){turn.note=plan.note;turn.noteCode=plan.code||plan.noteCode||'clarify'}
          turn.conversation=plan.tool==='converse'
          kind=plan.note?'notice':plan.tool==='ask'||turn.conversation?'ask':null
        }
      }
      if(plan?.memory){
        turn.memory=true
        if(turn.id!==counter)return emit(turn,'result',{code:'interrupted',...screen()})
        lastQuestion=lastAnswer=null
        lastHeard=''
        const current=()=>!disposed&&turn.id===counter
        if(plan.tool==='memoryInfo')memory?.cancel()
        const result=!memory||plan.tool==='memoryInfo'?{code:'memoryInfo',note:desk.memoryInfo}:
          await memory.run({...plan,text,seen:turn.seen,turnId:turn.id,guide,current})
        if(!current())return emit(turn,'result',{code:['memoryDone','memoryQueued'].includes(result.code)?result.code:'interrupted',...screen()})
        turn.note=result.note
        turn.noteCode=result.code
        void answer(turn,text,'notice',finalAt)
        return
      }
      if(memory?.visible())memory.cancel()
      turn.lastHeard=lastHeard
      if(kind!=='recall'&&turn.source!=='button'){
        lastHeard=draft||plan?.message||desk.pending||desk.locked||/输入|发送|确认|停止|改成|追加|密码|密钥|配对码|令牌|token|password/i.test(text)?'':text
      }
      if(kind){
        void answer(turn,text,kind,finalAt)
        return
      }
      decision=null
      const before=desk.lastView
      const seq=sequence
      await desk.spoken(text,suggestion,draft,plan)
      if(disposed)return
      if(desk.lastOperation?.id!==desk.current?.id)desk.lastOperation=null
      if(!plan&&assistant.waitingForTarget(desk)&&!['ignored','filler'].includes(decision?.code))assistant.waiting=null
      if(['ignored','filler'].includes(decision?.code)&&!desk.pending&&!desk.locked)lastHeard=turn.lastHeard
      else lastQuestion=lastAnswer=null
      const view=desk.lastView
      const timing={routeMs:now()-finalAt}
      if(plan?.tool==='openAndAsk'&&desk.current&&desk.reading&&decision?.code!=='readError'){
        void answer(turn,text,'ask',finalAt)
        return
      }
      if(desk.inChat&&sequence!==seq&&view?.title==='正在回答'){
        reply=turn
        emit(turn,'chat',timing)
        return
      }
      const code=decision?.code||(desk.pending?'preview':desk.choices?'candidates':
        before!==view?'handled':'unmatched')
      emit(turn,'result',{...timing,code,detail:decision?.detail||'',
        screen:view?.title||'',target:desk.current?.display||'',mode:desk.inChat?'chat':'desk'})
    })
  }
  function receive(event,source='voice'){
    if(disposed)return
    if(event==='start')return start(source)
    if(event.startsWith('partial:')){
      const text=event.slice(8)
      if(active&&!breath(text))classification?.abort()
      emit(active,'partial',{text})
      desk.partial(text)
      return
    }
    if(event==='quiet')return empty()
    if(event.startsWith('chat:')){
      if(!desk.inChat&&!reply?.question)return
      const data=JSON.parse(event.slice(5))
      if(data.serial!==sequence)return
      if(data.audio){
        playback=true
        if(reply&&!reply.playing){
          reply.playing=true
          emit(reply,'audio')
        }
        return send({type:'audio.delta',audio:data.audio})
      }
      if(data.done){
        send({type:'audio.done'})
        if(reply?.question)conclude(reply.noteCode||'answered',{answer:reply.answer})
        return
      }
      if(reply?.question){
        if(data.unavailable){
          send({type:'playback.clear'})
          conclude('voiceError',{answer:reply.answer})
        }
        return
      }
      desk.answer(data)
      if(data.answer||data.unavailable){
        conclude(data.unavailable?'voiceError':'answered',{answer:data.answer})
      }
      return
    }
    if(event.startsWith('navigation:')){
      const [text,suggestion]=JSON.parse(event.slice(11))
      if(typeof text==='string'&&typeof suggestion==='string')return finish(text,suggestion,source)
      return
    }
    if(event.startsWith('text:'))return finish(event.slice(5),'',source)
    if(event==='error')close('asr')
  }
  return {
    open:()=>desk.open(),
    receive,
    text(value,source='text'){
      if(active||disposed)return false
      start(source)
      finish(value)
      return true
    },
    close(){disposed=true;void memory?.close();assistant.clear();classification?.abort();reply?.controller?.abort();reply=null;lastQuestion=lastAnswer=null;lastHeard='';desk.close()},
  }
}
