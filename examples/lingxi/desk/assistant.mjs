import {command,label,clip,approveDraft} from './actions.mjs'
import {memoryActions} from './memory.mjs'
import {stateName} from './reader.mjs'
import {statusRequest} from './live.mjs'
import {scrub,tools} from './guide.mjs'
import {nameRequest,findSession,sessionKey} from './session-names.mjs'

// Literal controls never need a model round trip. Free-form requests, even
// questions and corrections in a preview, go to the same assistant.
const control=/^(?:确认发送|确认停止|发送|发出去|停止任务|中断任务|发送吧|发出去吧|发送[呀啊]|发出去[呀啊]|取消|放弃|算了|取消发送|不要发送|不发送|恢复草稿|撤销|重新输入|清空输入框|退出灵犀|退出|刷新|刷新对话|刷新列表|安静阅读|恢复语音|帮助|聊天|打开编程|上一页|下一页|上一轮|下一轮|上一条|下一条|看回复|看提问|查看进度|换会话|换一个会话|会话列表|返回|回退|回退一下|回队|会退|回推|返回上一层|回到刚刚页面)[啊呀吧啦哦呢哈]*$/
const literal=/^(?:请)?(?:输入|写入|(?:改成|改为|修改为|追加|再加上|下达指令|发送)[，,。!！：:\s])/
const filler=/^(?:嗯|唔|呃|啊|喂|哦|额|哎|噢|哈|那个|这个|谢谢|好的|好吧|行吧|没事|知道了|ok|可以|对|好|行)+$/
const numbered=/^(?:打开|看看|看一下|进入|选择)?第?[一二两三四五六七八九十〇零\d]{1,3}(?:个|号|条)?(?:会话|对话|绘画)?$/
const localKind=new Set(['help','mute','unmute','repeat','recall','stopSpeech','listening'])
export function acknowledgement(text,desk){
  return desk.pending?.kind==='send'&&/^(?:嗯|哦|呃|好|好的|可以|没问题|行|对|是的|ok|不错|谢谢|知道了)+(?:呀|啊|吧|呢|的)?$/.test(command(text))
}
export function directControl(text,desk,kind,suggestion){
  if(desk.locked||desk.inChat&&!desk.memoryEnabled||desk.pending?.kind==='stop'||desk.choices||localKind.has(kind))return true
  const s=command(text)
  if(!s||approveDraft.test(s)||control.test(s)||literal.test(text.trim())||numbered.test(s))return true
  if(!desk.pending&&!desk.heldDraft&&/^(会对|回对)$/.test(s))return true
  if(statusRequest(s.replace(/绘画|会画|汇话|回话/g,'会话')))return true
  if(!desk.pending&&filler.test(s))return true
  if(/^(?:开启|打开|关闭|取消|显示|隐藏)(?:全部|语音|识别|实时)?字幕$/.test(s))return true
  if(desk.pending&&/^(?:发送|发出去|确认发送)(?:[了没吗呢吧呀啊嘛么啦]|没有|过)+$/.test(s))return true
  if(/^(?:打开|看看|查看|进入|切到|换到)/.test(s)){
    const request=nameRequest(text)
    if(request&&findSession(desk.rows,request,suggestion).length)return true
  }
  return false
}

const display={menu:'返回会话列表',back:'后退一步',open:'打开会话',showReply:'查看原文',progress:'查看进度',
  create:'新建会话',rename:'修改会话名',checkChange:'核对会话列表',converse:'接续对话',
  details:'会话详情',previousPage:'上一页',nextPage:'下一页',olderTurn:'上一轮',newerTurn:'下一轮',
  ask:'回答问题',openAndAsk:'打开并回答',draft:'填写草稿',revise:'修改草稿',keep:'保留草稿',clarify:'需要补充',ignore:'忽略背景语音'}
const needsRow=new Set(['open','openAndAsk','showReply','progress','details','draft','revise'])
const note=(text,code='clarify')=>({tool:'clarify',operation:display.clarify,note:text,code})
const idOf=d=>d.current?.id||null
const changeTools=new Set(['create','rename','checkChange'])

// Names must be grounded in this utterance, not copied from a previous turn
// or invented from a topic. Keep the same number aliases as voice navigation.
function proposedName(message,text){
  let name=message.normalize('NFKC').replace(/[\s“”「」"']/g,'')
  if(!/^[a-zA-Z0-9\u4e00-\u9fff][a-zA-Z0-9_\-\u4e00-\u9fff]{0,23}$/.test(name)||
     /^(?:会话|对话|绘画|会画|回话|名字|新名字|新会话|一个|这个|那个|session|无|null|undefined)$/i.test(name)||
     /确认发送|确认停止|配对码|密钥|密码|token|password/i.test(name))return ''
  const key=sessionKey(name)
  const said=command(text.normalize('NFKC')).replace(/[“”「」"']/g,'').replace(/(?:吧|啊|呀|好了|就行了|可以吗|的会话|这个会话)+$/,'')
  if(!sessionKey(said).endsWith(key)&&!said.includes(name.toLowerCase()))return ''
  if(/[a-zA-Z][零一二两三四五六七八九]$/.test(name))name=name.slice(0,-1)+key.slice(-1)
  return name
}

// State is per authenticated connection. References are resolved against the
// actual snapshot; neither a thread id nor a free-form command is a tool arg.
export class Assistant {
  constructor(){this.recent=[]}
  clear(){this.recent=[];this.waiting=this.naming=this.change=null}
  remember(d,text,outcome,operation){
    if(d.locked||d.inChat){this.clear();return}
    if(['ignored','filler','interrupted','empty'].includes(outcome))return
    if(outcome!=='nameNeeded')this.naming=null
    const area=idOf(d)
    this.recent=this.recent.filter(r=>r.area===area).slice(-3)
    this.recent.push({area,at:d.now(),text:scrub(text,145),operation,outcome})
  }
  waitingForTarget(d){
    return !!this.waiting&&this.waiting.until>d.now()&&this.waiting.area===idOf(d)
  }
  namingRequest(d){
    return this.naming?.until>d.now()&&this.naming.area===idOf(d)?this.naming:null
  }
  lastChange(d){
    if(!this.change||d.now()-this.change.at>120000)return null
    const i=d.rows.findIndex(r=>r.id===this.change.id)
    if(i>=0)return {number:i+1,name:label(d.rows[i]),tool:this.change.tool}
    return null
  }
  // Only the disposable lab implements these operations. Do not infer
  // success from a model answer or even from the method returning an id.
  async applyChange(d,plan){
    const {tool,name,id}=plan
    const result=(code,note,inline=false)=>({code,note,inline})
    if(d.pending||d.heldDraft)return result('clarify','草稿还在。请先处理草稿，再管理会话。')
    if(d.api.simulated!==true||typeof d.api.create!=='function'||typeof d.api.rename!=='function'){
      return result('unsupported','这里能操作已有会话。新建或改名请在电脑上完成，再说刷新列表。')
    }
    if(tool==='rename'&&!id)return result('missing','要改哪个会话的名字？请告诉我原来的名字或编号。')
    if(tool!=='checkChange'&&!name){
      this.naming={area:idOf(d),tool,id,until:d.now()+30000}
      return result('nameNeeded',tool==='create'?'新会话叫什么名字？':'想改成什么名字？',true)
    }
    if(tool==='checkChange'&&!id)return result('missing','这次没有查到新建或改名的记录。')
    const failure=result('changeError','没能核实列表变化，请刷新列表检查。')
    try{
      const duplicate=tool!=='checkChange'&&d.rows.find(r=>sessionKey(label(r))===sessionKey(name))
      let changed=id
      if(duplicate)changed=duplicate.id
      else if(tool==='create')changed=d.api.create(name)
      else if(tool==='rename')changed=d.api.rename(id,name)
      d.history=[]
      await d.open()
      if(d.closed)return failure
      const i=d.rows.findIndex(r=>r.id===changed)
      if(i<0||sessionKey(label(d.rows[i]))!==sessionKey(name))return failure
      d.index=i
      d.browse()
      const where=label(d.rows[i])+' 在第 '+(i+1)+' 个。'
      if(duplicate)return result('duplicate',where+(tool==='create'?'没有重复新建。':'未改名。'),true)
      if(tool==='checkChange')return result('checked',where,true)
      this.change={tool,id:changed,at:d.now()}
      return result(tool==='create'?'created':'renamed',(tool==='create'?'已模拟新建，':'已模拟改名，')+where,true)
    }catch{return failure}
  }
  async plan(d,guide,text,prior,signal){
    const current=idOf(d),rows=d.rows.slice(),held=d.pending||d.heldDraft
    const previous=d.trail?.find(id=>id!==current)
    const previousIndex=previous?rows.findIndex(t=>t.id===previous):-1
    const visible=Math.floor(d.index/9)*9
    const sessions=rows.flatMap((t,i)=>i<24||(i>=visible&&i<visible+9)||i===rows.length-1||i===previousIndex||t===d.current?
      [{number:i+1,name:scrub(label(t),25),topic:t.name!==t.id&&t.name!==label(t)?scrub(t.name,38):'',state:stateName(t.status)}]:[])
    const waiting=this.waitingForTarget(d)?this.waiting.message:null
    const naming=this.namingRequest(d),change=this.lastChange(d)
    const context={page:d.screen,current:d.current?scrub(label(d.current),25):null,total:rows.length,sessions,
      waitingForName:naming?.tool||null,lastChange:change,
      previousSession:sessions.find(r=>r.number===previousIndex+1)||null,
      visible:scrub((d.lastView?.lines||[]).map(l=>l.text).join(' '),320),
      draft:held?.kind==='send'?scrub(held.text,180):null,
      waitingForTarget:waiting?scrub(waiting,180):null,
      recent:this.recent.filter(r=>r.area===current&&d.now()-r.at<120000).map(({text,operation,outcome})=>({text,operation,outcome})),
      lastAnswer:prior?scrub(prior.answer,118):null}
    const result=await guide.plan(text,d.inChat?{chatOnly:true,sessions:[]}:context,signal)
    signal.throwIfAborted()
    if(d.closed||current!==idOf(d)||held!==(d.pending||d.heldDraft))return note('页面已经更新，请再说一次。')
    let {tool,target,message}=result||{}
    if(!tools.includes(tool)||typeof message!=='string'||typeof target!=='string')throw Error('invalid assistant response')
    if(Object.hasOwn(memoryActions,tool)){
      if(held)return note('草稿还在，请先处理草稿再操作记忆。')
      return {tool,memory:true,operation:memoryActions[tool],message}
    }
    if(d.inChat)return undefined
    if(change&&tool==='checkChange')target=String(change.number)
    let index=-1
    if(target==='current')index=current?rows.findIndex(t=>t.id===current):-1
    else if(target==='last')index=rows.length-1
    else if(target==='previous'){
      index=previousIndex
      if(index<0&&tool==='open')tool='menu'
      if(index<0&&tool==='ask')return note('还没有可核对的上一次访问记录。','missing')
    }else if(target!=='unclear'){
      if(!sessions.some(r=>String(r.number)===target))return note('没找到这个会话。请告诉我会话名或编号。','missing')
      index=Number(target)-1
    }
    if(index>=0&&(!rows[index]||rows[index].id!==d.rows[index]?.id))return note('会话顺序已变，请重新选择。')
    if(changeTools.has(tool)){
      this.waiting=null
      const last=change?rows[change.number-1]:null
      const id=tool==='checkChange'?last?.id:tool==='rename'?(
        naming?.tool==='rename'?naming.id:rows[index]?.id||(!current&&target==='current'?last?.id:null)):null
      const name=tool==='checkChange'?change?.name:proposedName(message,text)
      return {tool,operation:display[tool],manage:true,id,name}
    }
    if(tool==='clarify'||target==='unclear'&&tool==='ask')return target==='unclear'
      ?note('没找到明确的匹配，请说会话名或编号。','missing')
      :note(held?'你想怎样修改草稿？':'你想让我看哪一个会话，或替你做什么？')
    if(waiting&&index>=0&&(tool==='open'||tool==='draft')){
      tool='draft'
      message=waiting
    }
    if(!['ignore','keep'].includes(tool))this.waiting=null
    if(tool==='draft'||tool==='revise'){
      message=message.trim()
      // Quoted dictation takes precedence over a paraphrase, even when a
      // request to type it is embedded in a longer correction.
      const quoted=[...text.matchAll(/[“「"]([^”」"“「]+)[”」"]/gu)]
      if(quoted.length===1&&/(?:输入|写上|写入|写下|填入|写|填|改成|改为)[，,。！!、：:\s]*$/.test(text.slice(0,quoted[0].index))){
        message=quoted[0][1]
        tool='draft'
      }
      if(tool==='revise'&&!held)return note('当前没有草稿。你希望写什么？')
      if(!message||/\[已隐藏\]|\[链接\]|[\u0000-\u001f\u202a-\u202e]/.test(message)||Array.from(message).length>180){
        return note('没能完整整理这条消息。请说「输入」加原文，我会保留你的原话。')
      }
      if(index<0){
        this.waiting={area:current,message,until:d.now()+30000}
        return note('这条消息要给哪个会话？请说名字或编号。','needTarget')
      }
      if(held&&rows[index].id!==current)return note('当前还有草稿。请先取消或处理它，再换一个会话。')
    }
    if(needsRow.has(tool)&&index<0)return note('没找到你指的会话，请说会话名或编号。','missing')
    if(held&&['open','openAndAsk','showReply','progress','details','olderTurn','newerTurn','previousPage','nextPage'].includes(tool)){
      return note('草稿还在。想离开这条草稿，可以说取消。')
    }
    const named=needsRow.has(tool)&&index>=0?' · '+clip(label(rows[index]),18):''
    return {tool,index,operation:display[tool]+named,answerIndex:target==='current'?-1:index,
      message:tool==='draft'||tool==='revise'?message:''}
  }
}
