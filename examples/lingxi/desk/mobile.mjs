import {LiveDesk,navigationRequest} from './live.mjs'
import {clip,compact,command,label,approveDraft} from './actions.mjs'
import {stateName,turnName,wrap} from './reader.mjs'
import {readable} from './markdown.mjs'
import {terminalNames,nameRequest,findSession} from './session-names.mjs'

const day=86400000,offset=8*3600000
const two=n=>String(n).padStart(2,'0')
export function timeLabel(ms,now,short=false){
  if(!(ms>0&&Number.isFinite(ms)))return ''
  const stamp=new Date(ms+offset)
  const hh=two(stamp.getUTCHours())+':'+two(stamp.getUTCMinutes())
  const date=two(stamp.getUTCMonth()+1)+'/'+two(stamp.getUTCDate())
  if(Math.floor((ms+offset)/day)===Math.floor((now+offset)/day))return hh
  return short?date:date+' '+hh
}
const row=(text,style='answer')=>({text,style})
const length=s=>Array.from(s).length
const whole=31,userWidth=28,rows=13
const meta=(name,at,now,mine=false)=>row([name,timeLabel(at,now)].filter(Boolean).join('    '),mine?'rightmeta':'leftmeta')
function body(text,mine=false){
  const width=mine?userWidth:whole
  return text.split('\n').flatMap(line=>{
    const style=mine?'mine':/^【.*】$/.test(line)?'leftmeta':'answer'
    if(line.startsWith('| ')||line.startsWith('    - ')){
      // Ink collapses whitespace in text nodes. Keep spaces in code visible.
      const chars=Array.from(line.replace(/ {2,}/g,spaces=>'\u00a0'.repeat(spaces.length))),lines=[]
      for(let i=0;i<chars.length;i+=width)lines.push(row(chars.slice(i,i+width).join(''),style))
      return lines
    }
    return wrap(line,width).map(s=>row(s,style))
  })
}
function excerpt(text,mine,limit){
  const lines=body(text,mine)
  if(lines.length<=limit)return lines
  const keep=lines.slice(0,limit)
  keep.at(-1).text=clip(keep.at(-1).text+'…',mine?userWidth:whole)
  return keep
}
const question=(q,now,limit=2)=>[meta('你',q.at,now,true),...excerpt(q.text,true,limit)]

// The latest page includes the current question, visible reply or progress and,
// when it fits, earlier context in chronological order. Full message pages
// retain the original time and speaker, including for past turns.
export function conversationView(messages,index,thread,now){
  const msg=messages[index],round=msg.round??0
  const current=messages.filter(m=>(m.round??0)===round)
  const q=current.find(m=>m.role==='你'),a=current.find(m=>m.role==='回复')
  const running=msg.status==='inProgress'||!!msg.delivery
  const status=round?turnName(round):msg.delivery||({inProgress:'运行中',completed:'已完成',failed:'运行失败',interrupted:'已中断'})[msg.status]||'最近对话'
  const head=thread&&q?question(q,now,q.delivery?7:2):[]
  const mine=!thread&&msg.role==='你'
  let text=msg.text,at=msg.at,speaker=mine?'你':'Codex'
  if(thread){
    text=a?.text
    at=a?.at
    if(!a&&running&&q?.update){
      text=q.update;at=q.updateAt;speaker=q.delivery?'发送状态':'Codex · 进展'
    }else if(!a){
      text=running?'正在处理，回复会自动显示':status==='运行失败'?'任务运行失败':'本轮暂无文字回复'
      speaker='任务状态'
    }
  }
  const message=body(text,mine),parts=[]
  const heading=meta(speaker,at,now,mine)
  function nextLines(count){
    const last=message[count-1]
    if(message.length>count&&count>1&&last?.style==='leftmeta')count--
    return message.splice(0,count)
  }
  const first=[...head,heading,...nextLines(rows-head.length-1)]
  parts.push(first)
  while(message.length)parts.push([heading,...nextLines(rows-1)])
  if(thread&&!round&&parts.length===1){
    for(let r=1;r<=3&&first.length<=rows-3;r++){
      const old=messages.filter(x=>x.round===r)
      const answer=old.find(x=>x.role==='回复'),ask=old.find(x=>x.role==='你')
      if(!answer)break
      const free=rows-first.length
      const prev=[meta('Codex · '+turnName(r),answer.at,now),...excerpt(answer.text,false,free-1)]
      if(ask&&prev.length+2<=free)prev.unshift(...question(ask,now,1))
      first.unshift(...prev)
    }
  }
  return {parts,running,badge:thread?status:turnName(round)+(mine?'提问':'回复')}
}

const intro='直接说任务或提问'
const filler=/^(?:那个|这个|好的|好吧|行吧|是的|ok|谢谢|知道了|没事|[嗯唔额呃啊哦噢哈诶哎喂好行对\s…～~、·])+$/i
const dictating=/^(?:请)?(?:输入|写入|发送|发给(?:代码助手|codex)|下达指令)/
const sendStatus=/^(?:确认发送|发送|发出去)(?:了|啦|没|了吗|了没|了吧|过了|吗|呢|嘛|了没有|没有|了啊|了呀|了啦|了嘛|了呢|了么)$/
const editing=/^(?:请)?(?:改成|改为|修改为|追加|补充|再加上)/
const lock=/^(?:进入|开启|开始)?(?:安静阅读|静心阅读|安静模式)$/
const resumeVoice=/^(?:恢复语音(?:操作|控制)?|退出安静(?:阅读|模式)|继续听指令)$/
const stopListening=/^(?:请|请帮我|帮我)?(?:退出|退出灵犀|关闭灵犀|结束聆听|停止收音|停止录音|停止聆听|关闭麦克风|退出语音|断开连接|结束语音|结束对话)$/
const draftWords=/^(?:请)?(输入|写入|改成|改为|修改为|追加|补充|再加上)[，,。.!！、：:\s]*(.+)$/u
const captionsOn=/^(?:打开|开启|显示|显示全部|打开全部|开启全部)(?:语音|识别|实时)?字幕$/
const captionsOff=/^(?:关闭|关掉|隐藏|取消)(?:全部|语音|识别|实时)?字幕$/
const shortBack=/^(?:返回|回退|后退|退回|退回来|退回去|回去|退)(?:一下|下|一步|一层|一级|一页)?$/
// Two syllables are easy to revise at the ASR endpoint. Restrict these
// alternatives to a whole navigation utterance. Never rewrite a draft.
const spokenBack=/^(?:(?:回退|会退|回推|回队)(?:音|耶|诶|哎|呀|啊|吧|啦|哦|呢|哈|了)*[.…~～]*){1,3}$/
const unclearBack=/^(?:不会退|回退[一意]|会退[一意]|回对|会对)$/
const previousScreen=/^(?:回到|退回到?|返回到?|回|切回到?|回退到|后退到|退到)?(?:刚刚|刚才|之前|上)(?:的)?(?:那|这)?(?:一|1)?个?(?:页面|界面|画面|页|层|级|步)$/
function goBack(s){
  const phrase=s.replace(/^(?:好的|好|嗯)?(?:那就|那)?(?:请你|请|麻烦你|麻烦|能不能|能否)?(?:帮我|给我|我想)?/,'')
    .replace(/(?:一下|可以吗|好吗|行吗|吗)$/,'')
  // “上一页” still pages through text. An explicit return goes back one
  // screen, even if the speaker rephrases it in the same breath.
  if(phrase==='上一页'||phrase==='上页')return false
  return shortBack.test(phrase)||spokenBack.test(phrase)||
    previousScreen.test(phrase.replace(/^(?:回退|返回|后退|退回)(?:一下|下|一步)/,''))
}
const looksLikeCommand=/^(?:灵犀|回退|退回|后退|返回|回到|回上|上一个页|下一个页|翻到|切换|换会话|看回复|打开|看看|看一下|看一看|查看|帮我看|请看|查找|显示|关闭字幕)/
const savedFields=['current','rows','index','messages','thread','message','page','reading','overlay','choices','desired','inChat']

// Remember only the final read-only screen of each interaction. All arrays
// here are replaced on refresh. Never save a confirmation, timer or nonce.
function bookmark(d){
  const v=d.lastView
  if(!v||d.pending||d.heldDraft||v.tap==='confirm'||v.draftMode||v.title==='正在回答'||v.title==='正在提交')return null
  const {nonce:_nonce,tap:_tap,...view}=v
  const state=Object.fromEntries(savedFields.map(k=>[k,d[k]]))
  const key=JSON.stringify([d.current?.id,d.inChat,d.index,d.desired,d.choices,v.title,
    v.chatMode&&[d.thread,d.message,d.page],v.listMode&&d.rows.map(t=>t.id)])
  return {view,state,key}
}

export class MobileDesk extends LiveDesk{
  constructor(options){
    super({...options,version:8})
    this.lastView=null
    this.liveText=null
    this.hypothesis=null
    this.history=[]
    this.subtitles=false
    this.quietRouting=true
    this.decide=options.decide||(()=>{})
    this.isQuestion=options.isQuestion||(()=>false)
    this.locked=false
    this.out=options.publish
    this.publish=view=>{
      const sheet=this.sheet
      this.sheet=null
      this.lastView={...view,...sheet}
      this.paint()
    }
  }
  close(){
    clearTimeout(this.answerTimer)
    clearTimeout(this.echoTimer)
    clearTimeout(this.hearingTimer)
    this.history=[]
    this.echo=this.hypothesis=null
    super.close()
  }
  sessionNames(){
    if(this.locked||this.inChat||this.pending||this.heldDraft)return []
    return terminalNames(this.rows,this.index-this.index%9)
  }
  async back(){
    this.wentBack=true
    const here=bookmark(this)
    const cancelled=this.pending?.kind||this.heldDraft?.kind
    this.reset()
    this.spokenFor=null
    let prev=this.history.pop()
    while(prev&&prev.key===here?.key)prev=this.history.pop()
    this.outcome=cancelled==='send'?'未发送':cancelled?'未停止':'已返回'
    if(!prev){
      if(this.current||this.choices||this.inChat||this.overlay||this.index)return this.open()
      this.outcome='已在列表'
      return
    }
    if(!prev.state.inChat)this.leaveChat()
    Object.assign(this,prev.state)
    if(this.current)this.trail=[this.current.id,...this.trail.filter(id=>id!==this.current.id)].slice(0,3)
    this.sheet=prev.view
    this.show(prev.view.title,[],prev.view.action,'ignore',prev.view.badge)
    if(prev.view.chatMode&&!this.inChat&&this.thread&&!this.page&&!this.message&&this.api.latest){
      this.follow(this.nonce,this.messages[0]?.status==='inProgress')
    }
  }
  reset(){
    super.reset()
    this.heldDraft=null
  }
  selected(title){
    if(title==='确认已过期'&&this.pending?.kind==='send')return this.holdDraft('确认已过期')
    if(this.api.simulated&&this.current&&!this.messages.length&&['最近没有文字问答','已取消'].includes(title)){
      this.reading=this.overlay=false
      this.reset()
      this.sheet={chatMode:true,lines:[row('还没有消息'),row('直接说要交给 Codex 的任务。')],
        field:'说出任务 · 核对后再发送',icon:'>'}
      return this.show(label(this.current),['还没有消息'],this.sheet.field,'ignore','模拟会话')
    }
    return super.selected(title)
  }
  // Keep the user's words separate from the one-time authorization. Expired
  // or uncertain previews cannot be executed even by a late confirmation.
  holdDraft(reason){
    const p=this.pending
    if(!p||p.kind!=='send')return
    this.reset()
    this.hideAnswer()
    this.heldDraft={kind:'send',id:p.id,text:p.text}
    this.echo=null
    this.sheet={chatMode:true,lines:[row('未发送 · '+reason,'leftmeta'),...excerpt(p.text,true,7)],
      field:'说「恢复草稿」重新核对',icon:'…'}
    this.decide('held',reason)
    this.show(clip(label(this.current),14),[p.text],'恢复草稿','ignore','草稿已保留')
  }
  // Keep the underlying view, scroll position, follow timer and back stack
  // intact. The answer is transient and never a confirmation surface.
  showAnswer(question,text='',hint='',inline=false){
    if(this.closed||this.locked||this.pending?.kind==='stop'||this.inChat)return
    clearTimeout(this.answerTimer)
    clearTimeout(this.hearingTimer)
    clearTimeout(this.echoTimer)
    this.echo=this.liveText=this.hypothesis=null
    this.capturing=this.hearing=false
    this.answerCard={question,text,hint,inline}
    this.paint()
    this.answerTimer=setTimeout(()=>this.hideAnswer(),text?16000:8000)
    this.answerTimer.unref?.()
  }
  hideAnswer(){
    if(!this.answerCard)return
    clearTimeout(this.answerTimer)
    this.answerCard=null
    this.paint()
  }
  paint(){
    if(this.closed||!this.lastView)return
    const v=this.lastView
    if(this.locked)return this.out({...v,field:'安静阅读 · 说「恢复语音」',icon:'阅',assist:'',composing:false,isLive:false})
    if(this.answerCard){
      const {question,text,hint}=this.answerCard
      if(v.listMode&&this.answerCard.inline)return this.out({...v,field:clip(text,26),assist:'',icon:'>'})
      if(v.draftMode){
        // A question about a draft must not hide or alter the text being
        // approved. Keep the visible draft and its original deadline.
        const context=text?[row('灵犀 · 草稿未发送','leftmeta'),...excerpt(text,false,Math.max(1,v.context.length-1))]:v.context
        return this.out({...v,context,field:text?'说「发送」或继续修改':'正在回答 · 未发送',assist:'',icon:'↑'})
      }
      if(!text)return this.out({...v,field:'你问  '+clip(question,18),assist:hint||'正在回答',icon:'…'})
      const lines=[row('你问  '+clip(question,23),'rightmeta'),row('灵犀','leftmeta'),
        ...body(readable(text)).slice(0,9)]
      if(v.chatMode&&v.lines?.length&&lines.length<=8){
        const tail=v.lines.slice(-(12-lines.length))
        lines.unshift(...tail,row(''))
      }
      return this.out({title:v.title,badge:hint||'语音问答',chatMode:true,lines,field:'继续问或直接说操作',assist:'可打断',
        clock:timeLabel(this.now(),this.now()),icon:'>',action:'继续问或直接说操作'})
    }
    const composing=this.liveText!==null
    if(this.hearing&&!this.hypothesis&&!composing&&!this.pending){
      return this.out({...v,field:v.field||v.action,assist:'在听',icon:'•••',composing:false,isLive:false})
    }
    const heard=this.hypothesis||this.echo
    if(heard&&!composing&&!(v.draftMode&&!this.hypothesis)){
      const note=this.pending?.kind==='stop'?'说「确认停止」':this.hypothesis?'':this.outcome||''
      const prefix=this.hypothesis?'识别中  ':'你说  '
      const size=v.draftMode?17:note?Math.min(18,23-length(note)):23
      const cancelled=note==='未发送'||note==='未停止'
      const field=prefix+clip(heard,size)+(cancelled?' · '+note:'')
      return this.out({...v,field,assist:cancelled?'':note,clock:timeLabel(this.now(),this.now()),
        composing:false,isLive:false,icon:this.hypothesis?'…':v.icon||'>'})
    }
    const isLive=composing&&!!this.liveText
    const tail=isLive?Array.from(this.liveText):[]
    const field=composing?(tail.length>27?'…'+tail.slice(-26).join(''):this.liveText||'正在听…'):
      v.field||v.action
    this.out({...v,field,composing,isLive,clock:timeLabel(this.now(),this.now()),icon:composing?'•••':v.icon||'>'})
  }
  speechStart(visible=this.nonce){
    this.hideAnswer()
    super.speechStart(visible)
    this.capturing=true
    clearTimeout(this.hearingTimer)
    if(this.locked||this.pending||this.closed)return
    // Give brief noises time to end. This is a mic indicator, not a command,
    // and never changes the page, approval nonce or scroll position.
    this.hearingTimer=setTimeout(()=>{
      if(this.closed||this.locked||!this.capturing||this.hypothesis||this.liveText)return
      this.hearing=true
      this.paint()
    },350)
    this.hearingTimer.unref?.()
  }
  partial(text){
    if(this.closed||this.locked||!this.capturing)return
    if(text===null){
      this.capturing=false
      clearTimeout(this.hearingTimer)
      if(this.hearing||this.hypothesis||this.liveText){
        const notify=!this.pending&&(this.hearing||this.hypothesis)
        this.hearing=false
        this.hypothesis=this.liveText=null
        if(notify){
          clearTimeout(this.echoTimer)
          this.echo=null
          this.out({...this.lastView,field:'没听清，请再说一次',assist:'',icon:'>',composing:false,isLive:false})
          this.echoTimer=setTimeout(()=>this.paint(),2000)
          this.echoTimer.unref?.()
        }else this.paint()
      }
      return
    }
    const key=command(text)
    const show=this.inChat||(this.current&&(dictating.test(key)||this.pending?.kind==='send'&&editing.test(key)))
    const next=key&&show?compact(text):null
    const partial=!next&&key&&this.echoable(text)?compact(text):null
    if(this.liveText===next&&this.hypothesis===partial)return
    this.liveText=next
    this.hypothesis=partial
    this.paint()
  }
  echoable(text){
    const s=command(text)
    return !!s&&(this.subtitles||this.directed(text)||this.isQuestion(text)||looksLikeCommand.test(s)||unclearBack.test(s)||/^[上下]一夜[啊呀吧啦了呢哦哈]*$/.test(s))
  }
  directed(text){
    const s=command(text),mode=s.replace(/[啊呀吧啦了呢哦哈]+$/,'')
    if(stopListening.test(mode)||resumeVoice.test(mode))return true
    if(this.locked||!s||filler.test(s))return false
    const request=nameRequest(text)
    if(request&&(request.latin||request.explicit||findSession(this.rows,request).length))return true
    return this.inChat||goBack(mode)||captionsOn.test(mode)||captionsOff.test(mode)||lock.test(mode)||dictating.test(s)||
      approveDraft.test(s)||sendStatus.test(s)||this.heldDraft&&/^(恢复草稿|取消|取消发送|放弃|不要发送|不发送)$/.test(mode)||this.pending&&(
      editing.test(s)||/^(取消|取消发送|放弃|算了|清空|清空输入框|不发送|不要发送|撤销|重新输入|确认发送|确认停止)$/.test(mode)
    )||navigationRequest(s,!!this.current)
  }
  async refreshLatest(nonce,running){
    if(this.locked||this.closed||nonce!==this.nonce)return
    const pending=this.messages[0]
    if(!pending?.delivery)return super.refreshLatest(nonce,running)
    // The service may return the preceding turn until a queued request starts.
    // Don't present that response as the answer to the new instruction.
    const t=this.current
    const valid=()=>!this.closed&&!this.locked&&this.current===t&&!this.pending&&nonce===this.nonce
    try{
      const latest=await this.api.latest(t.id)
      if(!valid())return
      const match=latest.find(m=>m.role==='你'&&m.text===readable(pending.text)&&(!m.at||m.at>=pending.at-5000))
      if(match){
        const recent=await this.api.recent(t.id)
        if(!valid())return
        if(recent.some(m=>m.role==='你'&&m.round===0&&m.text===match.text)){
          this.messages=recent
          return this.renderMessage(0)
        }
      }
    }catch{}
    if(valid())this.follow(nonce,this.now()-pending.at<30000)
  }
  submitting(p){
    const at=this.now(),t=this.current
    this.lastOperation=null
    const text=p.kind==='send'?p.text:'请求停止本轮任务'
    const lines=[meta('你',at,at,true),...excerpt(text,true,7),meta('提交状态',at,at),row('提交中，请勿重复操作')]
    this.sheet={chatMode:true,lines,field:'正在提交',icon:'…'}
    this.show(clip(label(t),14),[text],'正在提交','ignore','提交中')
  }
  stopped(t){return this.receipt('已请求停止',t,{kind:'stop'})}
  async receipt(title,t,p){
    if(this.closed||this.current?.id!==t.id)return
    const at=this.now(),simulated=!!this.api.simulated
    const stopped=p.kind==='stop'
    const status=simulated?(stopped?'模拟已停止':'模拟已发送'):title==='已启动'?'已发送':title
    this.lastOperation={id:t.id,at,kind:p.kind,status,simulated}
    // A successful first message supersedes the empty placeholder. Back
    // should return to the list instead of resurrecting an empty chat.
    if(simulated&&t.empty&&!stopped){
      this.history=this.history.filter(h=>h.state.current?.id!==t.id)
      t.empty=false
    }
    this.thread=this.reading=true
    this.message=this.page=0
    this.overlay=false
    this.outcome=status
    this.decide(stopped?'stopped':title==='已排队'?'queued':'sent',status)
    if(stopped||simulated){
      try{
        const recent=await this.api.recent(t.id)
        if(this.closed||this.current?.id!==t.id)return
        if(recent.length)this.messages=recent
      }catch{}
      if(this.messages.length)return this.renderMessage(0,status)
    }
    const update=title==='已排队'?'正在等待前一轮结束，启动后会自动更新。':
      stopped?'已请求停止，等待状态更新。':'等待最新回复，可说「刷新对话」。'
    const sent={role:'你',text:p.text||'停止任务',round:0,at,delivery:status,update,updateAt:at}
    this.messages=[sent,...this.messages.filter(m=>!m.delivery&&m.round<9).map(m=>({...m,round:m.round+1}))]
    this.renderMessage(0,status)
  }
  // Tool names have no path to confirm, send, stop or authorize. The only
  // operation on a message is to create a new visible, unconfirmed draft.
  async useTool(plan){
    const {tool,index,message}=plan
    if(tool==='keep'||tool==='ignore'){
      this.decide(tool==='keep'&&this.pending?'preview':tool==='keep'?'filler':'ignored')
      this.paint()
      return
    }
    if(tool==='menu'){
      this.wentBack=true
      this.history=[]
      this.lastOperation=null
      return this.open()
    }
    if(tool==='back'){
      await this.back()
      return this.decide('back',this.outcome)
    }
    if(tool==='draft'||tool==='revise'){
      if(!this.rows[index])return this.decide('missing')
      if(this.current?.id!==this.rows[index].id){
        await this.select(index)
        if(this.closed||this.current?.id!==this.rows[index]?.id||!this.reading&&!(this.api.simulated&&this.current.empty))return
      }
      this.reading=this.overlay=false
      this.spokenFor=null
      this.echo=null
      return this.preview('send',message)
    }
    if(tool==='open'||tool==='openAndAsk')return this.select(index)
    if(tool==='showReply')return this.select(index,'回复')
    if(tool==='progress'||tool==='details')return this.applyRead(tool,index)
    const nav={previousPage:'上一页',nextPage:'下一页',olderTurn:'上一轮',newerTurn:'下一轮'}
    if(Object.hasOwn(nav,tool))return this.handle(nav[tool],true)
    this.decide('unmatched')
  }
  async spoken(text,suggestion='',composition,plan){
    const hadRequest=!!this.hypothesis
    const showing=this.liveText!==null||!!this.hypothesis||this.hearing
    clearTimeout(this.hearingTimer)
    this.capturing=this.hearing=false
    this.liveText=this.hypothesis=null
    const before=this.lastView
    const reviewing=!!this.pending
    const key=command(text),mode=key.replace(/[啊呀吧啦了呢哦哈]+$/,'')
    let origin,feedback=false
    try{
      if(this.closed)return
      if(stopListening.test(mode))return this.end()
      if(resumeVoice.test(mode)){
        if(!this.locked)return
        this.decide('resumed')
        this.locked=false
        this.paint()
        if(this.thread&&this.reading&&!this.page&&!this.message&&!this.overlay&&this.api.latest)this.follow(this.nonce,true)
        return
      }
      if(this.locked)return this.decide('locked')
      if(this.pending?.kind==='send'&&mode==='恢复草稿'){
        this.decide('preview')
        return this.paint()
      }
      if(plan&&!this.inChat&&this.pending?.kind!=='stop'){
        this.wentBack=false
        origin=bookmark(this)
        feedback=!['ignore','keep','draft','revise'].includes(plan.tool)
        if(feedback){
          clearTimeout(this.echoTimer)
          this.echo=compact(text)
          this.outcome=plan.operation
        }
        return await this.useTool(plan)
      }
      if(composition&&this.current&&!this.inChat&&!this.choices&&this.pending?.kind!=='stop'){
        origin=bookmark(this)
        this.spokenFor=null
        this.echo=null
        this.reading=this.overlay=false
        return this.preview('send',composition)
      }
      if(!this.inChat&&lock.test(mode)&&!this.pending){
        this.decide('quiet')
        this.locked=true
        this.echo=null
        clearTimeout(this.echoTimer)
        clearTimeout(this.followTimer)
        this.paint()
        return
      }
      this.wentBack=false
      feedback=this.echoable(text)||(hadRequest&&!!key&&!filler.test(key))
      if(feedback){
        clearTimeout(this.echoTimer)
        this.echo=compact(text)
        this.outcome=''
        // If a lookup is slow, show the final transcript on the current page.
        this.echoTimer=setTimeout(()=>this.paint(),180)
        this.echoTimer.unref?.()
      }
      if(captionsOn.test(mode)||captionsOff.test(mode)){
        if(this.pending)await this.back()
        this.subtitles=captionsOn.test(mode)
        this.decide('captions',this.subtitles?'全部字幕':'仅指令')
        this.outcome=this.subtitles?'全部字幕':'仅指令'
        return
      }
      if(goBack(mode)||!this.pending&&!this.heldDraft&&/^(会对|回对)$/.test(key)&&!/[?？]/.test(text)){
        await this.back()
        this.decide('back',this.outcome)
        return
      }
      if(this.current&&this.reading&&!this.pending&&!this.overlay&&/^[上下]一夜$/.test(mode)){
        origin=bookmark(this)
        return await super.spoken(mode[0]+'一页')
      }
      if(!this.directed(text)){
        // A nontrivial unrecognized utterance must still invalidate a pending
        // write. Filler sounds never count as approval or renew the deadline.
        if(this.pending&&key&&!filler.test(key)){
          if(this.pending.kind==='send')return this.holdDraft('没听清操作')
          this.reset()
          if(this.messages.length){
            this.thread=this.reading=true
            this.message=0
            return this.renderMessage(0,'已取消 · 未执行')
          }
          return this.selected('已取消')
        }
        this.decide(filler.test(key)?'filler':feedback?'unmatched':'ignored')
        return
      }
      origin=bookmark(this)
      this.nameSuggestion=suggestion
      await super.spoken(text)
    }finally{
      this.nameSuggestion=''
      this.spokenFor=null
      if(!this.closed){
        if(reviewing&&!this.pending&&before===this.lastView&&!this.wentBack)this.selected('已取消')
        if(origin&&!this.wentBack&&before!==this.lastView&&origin.key!==bookmark(this)?.key){
          if(this.history.at(-1)?.key!==origin.key)this.history.push(origin)
          if(this.history.length>20)this.history.shift()
        }
        if(feedback){
          if(!this.outcome&&before===this.lastView&&!this.pending&&unclearBack.test(mode))this.outcome='可说「返回」'
          if(!this.outcome&&before===this.lastView&&!this.pending&&(!this.subtitles||this.directed(text)))this.outcome='未匹配'
          const hint=this.lastView?.field
          if(!this.outcome&&before!==this.lastView&&hint&&/^(已|草稿已)/.test(hint))this.outcome=hint.split(' · ').at(-1)
          if(before===this.lastView||this.outcome)this.paint()
          clearTimeout(this.echoTimer)
          this.echoTimer=setTimeout(()=>{
            this.echo=null
            this.outcome=''
            this.paint()
          },3500)
          this.echoTimer.unref?.()
        }else if(showing&&before===this.lastView)this.paint()
      }
    }
  }
  help(){
    this.overlay=true
    const tips=this.inChat?['直接提问，随时插话','「打开编程」回到列表']:
      this.current?['问「这轮结果怎么样」可插话','「上一页」和「下一页」翻页','「上一轮」看之前的问答','直接说任务，核对后说「发送」','「问 Codex」加问题可起草消息']:
      ['「第二个」或「看看」加会话名','「看看空闲的第一个会话」','问「有几个会话在运行」可插话']
    this.show('语音操作',[...tips,'「回退一下」返回刚才的页面','「开启字幕」显示全部识别文字',
      '「关闭字幕」只显示指令','「退出灵犀」停止收音'],'回退一下 · 退出灵犀','ignore','帮助')
  }
  missed(){}
  answer(event){
    if(!this.closed&&this.inChat&&event.answer){
      const lines=body(readable(event.answer)).slice(0,rows)
      this.sheet={chatMode:true,lines,field:'继续说话 · 打开编程'}
      return this.show('语音回答',[lines[0]?.text||''],'继续说话 · 打开编程','ignore','聊天')
    }
    return super.answer(event)
  }
  browse(prompt){
    const count=this.rows.length
    if(!count)return super.browse(prompt)
    const start=this.index-this.index%9
    const now=this.now()
    const entries=this.rows.slice(start,start+9).map((t,i)=>{
      const linked=!!t.panes?.length
      const display=label(t)
      const sub=linked&&t.name!==t.id&&t.name!==display?t.name:''
      const state=stateName(t.status)
      return {num:String(start+i+1),name:clip(display,10),sub:clip(sub,10),
        when:timeLabel((t.updatedAt||0)*1000,now,true),state:state?(t.status?.type==='active'?'● ':'· ')+state:'',
        tone:t.status?.type==='active'?'busy':'idle'}
    })
    const hint=this.discarded==='send'?'未发送':this.discarded?'未停止':''
    this.discarded=null
    const tmux=this.rows.filter(t=>t.panes?.length).length
    const detail=tmux===count?'TMUX  '+count:'会话  '+count
    const more=count>9?'   '+(start/9+1)+'/'+Math.ceil(count/9):''
    this.sheet={entries,listMode:true,field:count>9?'说编号、会话名或「下一页」':'说编号或「打开」加会话名',icon:'>_'}
    this.show(prompt||'Codex 会话',[entries[0].name],this.sheet.field,'ignore',(hint?hint+'   ':'')+detail+more)
  }
  getFeed(){return conversationView(this.messages,this.message,this.thread,this.now())}
  messagePageCount(){return this.getFeed().parts.length}
  renderMessage(page,hint){
    this.overlay=false
    const {parts,badge,running}=this.getFeed()
    this.page=Math.min(parts.length-1,Math.max(0,page))
    const lines=parts[this.page]
    this.sheet={chatMode:true,lines,field:hint||(page<0?'已经是第一页':page>=parts.length?'已经是最后一页':intro),
      icon:'↑',assist:this.page+1<parts.length?'下一页 · 回退':'上一轮 · 回退'}
    this.show(clip(label(this.current),14),[lines[0].text],intro,'ignore',badge+(parts.length>1?'   '+(this.page+1)+'/'+parts.length:''))
    if(this.thread&&!this.page&&!this.message&&this.api.latest)this.follow(this.nonce,running)
  }
  previewPage(){
    const p=this.pending
    if(p.kind!=='send')return super.previewPage()
    // All 180 code points fit in seven rows. Revisions replace the pending
    // request, timer and nonce, and always require a fresh spoken confirmation.
    p.pages=[wrap(p.text,28)]
    p.page=0
    const space=Math.floor((204-p.pages[0].length*20)/19)
    const notes=this.messages.length?conversationView(this.messages,0,true,this.now()).parts[0]:[row('请先核对目标和语音识别结果')]
    const context=notes.slice(-space)
    if(context[0].style==='answer'||context[0].style==='mine'){
      const meta=notes.slice(0,notes.length-space).findLast(x=>x.style.endsWith('meta'))
      if(meta)context[0]=meta
    }
    this.sheet={draftMode:true,draft:p.pages[0],counter:length(p.text)+' / 180',
      context,field:'说「发送」 · 改成… · 追加… · 取消',icon:'↑'}
    this.show(clip(label(this.current),14),[p.pages[0][0]],'确认发送','confirm','草稿 · 未发送')
  }
  async handle(text,localOnly=false){
    const raw=compact(text),s=command(raw)
    if(localOnly&&s==='返回')return this.back()
    if(!localOnly&&this.current&&!this.inChat){
      if(sendStatus.test(s)||approveDraft.test(s)&&/[?？]/.test(raw)){
        if(this.pending?.kind==='send'){
          this.decide('review','草稿还在 · 未发送')
          this.out({...this.lastView,field:'听到「'+clip(s,7)+'」· 请说「发送」',badge:'未发送'})
        }else{
          this.decide('noDraft','没有提交')
          this.outcome='没有提交'
          this.paint()
        }
        return
      }
      if(this.heldDraft?.id===this.current.id){
        const held=this.heldDraft
        if(s==='恢复草稿'||approveDraft.test(s))return this.preview('send',held.text)
        if(/^(?:取消|取消发送|放弃|不要发送|不发送)$/.test(s)){
          this.reset()
          return this.messages.length?this.renderMessage(0,'草稿已取消 · 未发送'):this.selected('已取消')
        }
        this.heldDraft=null
      }
      if(approveDraft.test(s)){
        if(this.pending?.kind==='send'){
          if(this.spokenFor!==this.nonce||this.tap!=='confirm'||this.now()-this.shown<850){
            this.decide('review','核对后再说发送')
            this.out({...this.lastView,field:'请核对后再说「发送」'})
            return
          }
          return this.confirm('确认发送')
        }
        if(!this.pending){
          const op=this.lastOperation
          const sent=op?.kind==='send'&&op.id===this.current.id&&this.now()-op.at<30000
          this.outcome=sent?op.status+' · 未重发':'没有待发草稿'
          this.decide('noDraft',sent?this.outcome:'当前没有待发送的草稿')
          return this.paint()
        }
      }
      if(this.pending?.kind==='send'&&/^(取消|取消发送|放弃|算了|清空|清空输入框|不发送|不要发送|撤销)(?:啊|吧|了|啦|呀|哦|呢|哈)*$/.test(s)){
        this.reset()
        if(this.messages.length){
          this.thread=this.reading=true
          this.message=0
          return this.renderMessage(0,'草稿已取消 · 未发送')
        }
        return this.selected('已取消')
      }
      const match=raw.match(draftWords)
      if(match&&command(match[2])&&(!this.pending||this.pending.kind==='send')){
        const edit=!['输入','写入'].includes(match[1])
        if(edit&&!this.pending)return this.selected('当前没有草稿')
        const value=/^(追加|补充|再加上)$/.test(match[1])?this.pending.text+match[2]:match[2]
        this.reading=this.overlay=false
        this.spokenFor=null
        return this.preview('send',value)
      }
    }
    // Only an explicit read request may use the second pass. No text from
    // the second pass is sent to the general interpreter or write handler.
    const request=!localOnly&&!this.inChat&&nameRequest(raw)
    if(request&&request.target!=='codex'&&!this.pending){
      const indices=findSession(this.rows,request,this.nameSuggestion)
      if(indices.length){
        this.reset()
        const action=request.action==='open'&&this.desired?this.desired:request.action
        if(indices.length>3){
          this.decide('candidates')
          return this.chooseFromList(action,'有重名，请说编号')
        }
        if(indices.length>1)return this.candidates(indices,action)
        this.outcome='→ '+clip(label(this.rows[indices[0]]),10)
        this.decide(findSession(this.rows,request).length?'named':'assisted',action)
        return this.applyRead(action,indices[0])
      }
      if(request.latin&&this.rows.length)return this.lookupMiss(request.action)
    }
    return super.handle(text,localOnly)
  }
}
