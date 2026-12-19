import {command,label,ordinal} from './actions.mjs'
import {findSession} from './session-names.mjs'
import {statusRequest} from './live.mjs'
import {stateName} from './reader.mjs'
import {scrub} from './guide.mjs'

// The answer path receives a read-only snapshot. It cannot dispatch an action,
// approve a draft, change selection, or promote a recognizer hint to a command.
const write=/^(?:输入|写入|改成|改为|追加|重新输入|补充|再加上|发给|发送|下达指令|确认|取消|中断|停止|执行|退出|关闭|开启|恢复|暂停|删除|清空)/
const move=/^(?:打开|切换|换到|进入|切到|选中|选第|翻到|跳到|回到|回退|返回|回去|退回|后退|上一页|下一页|上一轮|下一轮|换个会话|换会话|选择|刷新|显示|查看|看看|看一下|看一看|看回复|看提问)/
const question=/(?:什么|怎么|怎样|为何|为什么|如何|哪里|哪儿|哪个|哪些|几[个条页轮次点]|多少|是谁|谁在|啥|是否|有没有|能否|意味着|对不对|是不是|有无|多久|多长|几个|还能|哪一|吗$|了没$|完没$|没有$|了么$|了嘛$)/
const subject=/(?:会话|对话|任务|项目|进度|状态|回复|答复|刚才|上一|本轮|这一|当前|这里|这段|这个|内容|结果|提问|数据|正确率|成功率|召回|准确|测试|运行|空闲|还在跑|做完|完成|列表|页面|界面|提交|发出|指令|session|codex)/
const summarize=/^(?:总结|概括|归纳|简述|复述|提炼|解释|分析|说说|讲讲|介绍|说一下|讲一下|读一下|读一遍|读给我听|念一下|念一遍|朗读|播报|告诉我|回答一下|说下|讲下)/
const stopSpeech=/^(?:请)?(?:别说了|先别说了|停一下|打住|停下|别念了|停止播报|停止朗读|暂停播报|不用说了|不用读了|安静一下|别读了|可以了不用说了)[吧啊呀了]*$/
const replay=/^(?:把)?(?:刚才的?|上次的?)?(?:回答|回复)?(?:再说|再讲|再念|再读|重复|重播)(?:一遍|一次|一下|下)?$/
const recall=/^(?:你听(?:到|见)|刚才|刚刚|上次|我)(?:我|刚才|刚刚|上次|前面|之前|刚|最后|是|都|又|跟你|给你|向你|的)*(?:说|问|讲|听到|听见)(?:的|了|过|的是|过的|了些|了点|了个)*(?:什么|啥)(?:话|问题|内容)?$/
const headers=/^(?:嗯|呃|额|好的|好|那么|那|灵犀|小灵犀|请问|请你|请|我想问一下|我想问问|我想知道|麻烦你|麻烦|可不可以|能不能|能否|能帮我|可以|帮我|给我|让我|你能不能|你能|你可以)*/
const greeting=/^(?:你好|您好|嗨|哈喽|hello|早上好|晚上好|早安)(?:呀|啊|哇|呢|灵犀)*$/
const hearing=/(?:听(?:得|的|不)?(?:到|见|清楚|清)|收到)(?:我的?(?:声音|话|说的话|说话|讲话|说的内容)?)?(?:了)?(?:吗|么|没|没有|不|到吗|见吗)$|^(?:你)?(?:还)?(?:在吗|在不在|在听吗|有反应吗|有回应吗)$|^(?:我说的?)?这句(?:话)?(?:你)?(?:有没有|有没|有)(?:反应|回应|响应|回复)(?:吗)?$/
const ambient=/^(?:我等|我先|我昨天|自言自语|这东西|谁知道|不知道|他问|他说|她说|刚才说的是)/
const normalize=s=>command(s).replace(/(?:绘画|会画|汇话|回话|sessions?)/g,'会话')
const clean=s=>normalize(s).replace(headers,'').replace(/[啊呀吧啦哦哈嘛呢]+$/,'')
export function questionIntent(text,desk,prior=false){
  const s=normalize(text),body=clean(text)
  if(desk.locked||desk.pending?.kind==='stop'||!s)return null
  if(stopSpeech.test(s))return 'stopSpeech'
  if(desk.inChat||!body)return null
  if(greeting.test(body)||hearing.test(body))return 'listening'
  if(/^(?:发送|提交)(?:出去|成功|完|好|了|后|之后|以后|失败|出去了|没有|出去没|了吗|了没|该|怎么|为什么)/.test(body)&&
      /吗$|了没$|没有$|为什么|怎么|成功没/.test(body))return 'ask'
  const toggle=body.replace(/^能/,'').replace(/吗$/,'')
  if(/^(?:只看文字|只显示文字|静音|不要语音回复|关闭语音回答|关闭语音回复|关闭播报)$/.test(toggle))return 'mute'
  if(/^(?:取消静音|打开语音回复|开启语音回复|打开语音回答|恢复播报|恢复语音回复|开启播报)$/.test(toggle))return 'unmute'
  if(write.test(body))return null
  // A leading navigation verb alone does not decide whether the user wants
  // a page change or is asking about it. Keep explicit actions silent.
  if(move.test(body)&&!(/^(?:看看|看一下|看一看|查看|上一轮|下一轮)/.test(body)&&
      /什么|怎么|为什么|如何|多少|哪些|几[个条]|是否|有没有/.test(body)))return null
  if(replay.test(body))return 'repeat'
  if(recall.test(body))return 'recall'
  if(/^(?:怎么用|怎么操作|能做什么|你能做什么|有哪些指令|可以说什么)$/.test(body))return 'help'
  if(summarize.test(body)||/^(?:把|将).{0,40}(?:说说重点|讲讲|读出来|念出来|读给我听|总结|概括|解释)/.test(body))return 'ask'
  if(prior&&/^(?:然后呢|还有呢|还有吗|详细一点|详细点|展开说说|具体说说|说详细点|再详细一点|为什么呢|那.*呢)[啊呀]?$/.test(s))return 'ask'
  if(!question.test(body)&&!/[?？]\s*$/.test(text))return null
  if(ambient.test(body))return null
  const called=/^(?:灵犀|小灵犀|请问|我想知道|我想问|能不能告诉|你知道|你能|你是|你在|你好|你觉得)/.test(s)
  if(called||subject.test(body)||/^(?:怎么|如何|为什么|为何|什么是|啥意思|这是什么意思|什么意思|有几个|有哪些|一共几|第.+个|几点|现在几点|今天|能听到|你在吗|你还在吗|我上次|我刚才)/.test(body))return 'ask'
  // Content questions often have no UI noun, e.g. “这轮讲了什么” or
  // “差了百分之几”. A question word supplies the intent on an open thread.
  if(desk.current&&/多少|什么|啥|怎么样|怎样|如何|哪一|干嘛|结束了|完成了|百分之几|为什么|有几|怎么回事|跑完|做完|出结果|实验/.test(body))return 'ask'
  if(desk.rows.some(t=>command(label(t)).length>1&&body.includes(command(label(t)))))return 'ask'
  return null
}

// Keep the spoken payload literal. Only strip leading address words before
// an explicit dictation verb, never search for a command in the middle.
export function dictation(text,desk,previous){
  if(!desk.current||desk.inChat||desk.locked||desk.choices||desk.pending?.kind==='stop')return
  const raw=text.trim().replace(/^(?:(?:呃|嗯|额|那么|那|好的|好|让我们|我们|来|灵犀|请你|请|麻烦你|帮我|我是让你|我是说|我让你|我的意思是|你去|去帮我|去|直接|现在|再|替我|我想|能不能|你可以|你能)[，,。！!、：:\s]*)+/u,'')
  if(command(raw)==='发送'&&!desk.pending&&!desk.heldDraft&&previous?.kind==='ask')return previous.question
  const m=raw.match(/^(输入|写入|(?:问(?:一问|一下|问)?|发给|告诉|转告|转给)\s*(?:code\s*x|代码助手))[，,。！!、：:\s]*(.*)$/iu)
  if(!m)return
  if(/^(?:输入|写入)$/.test(m[1])&&/^(?:后|之后|为什么|怎么|的内容|了)/.test(m[2])&&/输入.{0,12}(?:总要|不能|怎么才能|为什么要|了怎么|以后|之后)/.test(raw))return
  if(command(m[2]))return m[2]
  if(!/^(?:输入|写入)$/.test(m[1]))return desk.pending?.text||desk.heldDraft?.text||(previous?.kind==='ask'?previous.question:null)
}

export function safeAnswer(value){
  const text=scrub(String(value||'').replace(/[\x00-\x1f*#`]+/g,' ').replace(/\s+/g,' ').trim(),118)
  if(!text||/确认发送|确认停止|确认执行|配对码|[\u202a-\u202e]/.test(command(text)))throw Error('unsafe speech')
  return text
}
const visibleRow=t=>({name:scrub(label(t),28),status:stateName(t.status)||'未知',
  subject:t.name!==t.id&&t.name!==t.display?scrub(t.name,48):''})
const message=m=>({role:m.role,text:scrub(m.text,800),update:scrub(m.update,180),round:m.round,status:m.status})
function namedTargets(rows,s){
  // Use the same exact and spoken digit matching as navigation. Do not
  // downgrade an unknown numbered sibling to its unnumbered parent.
  const parts=s.match(/[a-z][a-z0-9_-]*[零一二两三四五六七八九]?/g)||[]
  const indices=new Set(parts.flatMap(target=>findSession(rows,{target})))
  return rows.filter((t,i)=>indices.has(i)||[label(t),...(t.panes||[]).map(p=>p.session)].some(v=>{
    const key=command(v)
    return key&&!/^[a-z]/.test(key)&&key.length>1&&s.includes(key)
  }))
}
export async function resolveQuestion({desk,text,kind,prior,lastHeard,guide,signal,scope={}}){
  const raw=normalize(text),s=clean(text)
  const {current,rows,api}=desk
  if(kind==='listening')return greeting.test(s)?'你好，我在听。':'听到了，我在听。'
  if(kind==='repeat')return prior?.answer||'这页还没有上一条语音回答。'
  if(kind==='recall')return lastHeard?'上一句听到的是，'+scrub(lastHeard,72):'这次连接中没有适合复述的上一句。'
  if(/记忆|memory/.test(s)&&/接入|接上|接进|接了|连上|打通|启用|开启|你有|你能记|你用|用了|用上/.test(s)&&!/召回|正确率|实验结果/.test(s)){
    return desk.memoryInfo||'没有接入长期记忆。'
  }
  if(/(?:删除|删掉|移除|销毁|关掉|关闭).{0,15}(?:会话|对话)|(?:会话|对话).{0,10}(?:删除|删掉|移除|销毁|关掉|关闭)/.test(s)){
    return '这里不支持删除或关闭会话，列表没有变化。'
  }
  if(scope.conversation)return respond(desk,text,{mode:'日常闲聊，结合前文接着聊，无需询问会话或项目。'},prior,guide,signal)
  const op=desk.lastOperation
  const recent=op&&op.id===current?.id&&desk.now()-op.at<180000?op:null
  if(/^(?:你好)?你(?:还)?在(?:听|听我说话)?吗$/.test(s))return '在，我在听。'
  if(/^(?:现在|目前|北京时间)?几点(?:钟|了|钟了)?$/.test(s)){
    const time=new Date(desk.now()+8*3600000)
    return '现在是北京时间 '+time.getUTCHours()+' 点 '+time.getUTCMinutes()+' 分。'
  }
  if(/(?:听到|听见|收到)(?:我|我的声音|我说话|我说的话)(?:了)?(?:吗|没|没有)$/.test(s))return '听到了，你可以直接问当前页面的问题。'
  if(desk.pending?.kind==='send'&&/发出|发送|提交|草稿|输入/.test(s))return '草稿还在 '+label(current)+'，尚未发出。可以继续修改，或按屏幕上的提示提交。'
  if(kind==='help'||/输入|发送|发给|发过|发出/.test(s)&&/为什么.*(?:总是|需要|每次)|怎么|如何|必须|麻烦|一定要/.test(s))
    return current?'直接说要做的任务，看到草稿后再单独说发送。要请代码助手回答，直接说问 Codex 加上问题。':'先打开一个会话，就能直接说任务，也可以问我列表里的情况。'
  if(/(?:当前|现在|我|这)(?:我)?(?:在|位于|打开的|选择的|看的是|是|看的|所在的|哪个)*哪(?:里|儿|一?个会话|个页面)|这是哪(?:个|一)会话/.test(raw)&&!/运行|空闲|在跑|授权/.test(raw)){
    return current?'你在 '+label(current)+' 会话，第 '+(desk.page+1)+' 页。':'你在'+desk.screen+'，有 '+rows.length+' 个会话。'
  }
  const names=namedTargets(rows,s)
  if(recent&&(!names.length||names.length===1&&names[0].id===current.id)&&
    /为什么|怎么|为何|刚刚|刚才|是不是|有没有|是否|成功|了吗|了没/.test(s)&&
    /进入|跳转|回到|切到|发出去|发到|发给|提交|已启动|已排队|发送之后|发送成功|停止任务/.test(s)){
    const name=label(current)
    if(recent.simulated)return '刚才在 '+name+' 模拟'+(recent.kind==='stop'?'停止了任务':'发送了消息')+'，所以这里显示操作结果。真实项目没有变化。'
    return name+' 的消息'+recent.status+'。'+(recent.status==='已排队'?'前一轮还没结束，这条指令在等待。':
      recent.kind==='stop'?'请在对话中查看最终状态。':'发送后会留在会话里，方便你看进度和回复。')
  }
  const count=!/第几个/.test(s)&&/多少|几[个条]|哪些|都有谁|哪几|哪一些/.test(s)
  if(count&&(!names.length||/有哪些|哪几个/.test(s))&&(/(?:多少|几|哪些|哪几)(?:个|条)?(?:正在|还在|在)?(?:运行|待授权|跑|空闲|任务|项目|会话)|运行|空闲|在跑|授权|列表/.test(s)||!current&&/会话|任务|项目/.test(s))){
    const state=/空闲|空弦|闲着|空着/.test(s)?'空闲':/运行|在跑|忙/.test(s)?'运行中':/授权/.test(s)?'待授权':null
    const items=state?rows.filter(t=>stateName(t.status)===state):rows
    const list=items.slice(0,6).map(label).join('、')
    return '列表中有 '+items.length+' 个'+(state?state+'的':'')+'会话'+
      (list&&(/哪些|哪几|都有|分别|名字|叫什么/.test(s)||state&&items.length<=3)?'，'+list+(items.length>6?'等':''):'')+'。'
  }
  const rank=s.match(/第[零一二两三四五六七八九十\d]{1,3}个/)
  const filter=rank&&statusRequest(s.split(/会话|对话/)[0].replace(/(?:是|叫|的)?(?:什么|哪个|哪一).*/,''))
  const pool=filter?rows.filter(t=>stateName(t.status)===filter.state):rows
  const follow=prior?.targetId&&/^(?:那|它|接着|还有|再|然后|为什么|详细|具体)/.test(raw)&&!/(?:当前|这一页|这个页面)/.test(s)
  const visited=!rank&&!names.length&&!/新建|创建|改名|换名|当前|现在这个/.test(s)&&
    /(?:刚刚|刚才|上次|之前|上一个).{0,12}(?:会话|对话)|(?:刚刚|刚才|上次|之前)(?:我|你)?(?:打开|看过|进过|进去|访问)(?:的|了)/.test(s)
  const previousId=visited&&desk.trail?.find(id=>id!==current?.id)
  const target=visited?rows.find(t=>t.id===previousId):scope.index>=0?rows[scope.index]:rank?pool[ordinal(rank[0])-1]:names.length===1?names[0]:
    follow?rows.find(t=>t.id===prior.targetId):current
  scope.targetId=target?.id
  if(visited&&!target)return '还没有可核对的上一次访问记录。'
  if(target&&(visited||scope.index>=0)&&/叫什么|哪个会话|会话名|哪一个会话|第几个|什么名字/.test(s)&&!count&&!rank){
    return (visited?'上次打开的是 ':'')+label(target)+'，在列表第 '+(rows.indexOf(target)+1)+' 个。'
  }
  if(rank&&!target)return '列表里没有这个编号。'
  if(rank&&/叫什么|是什么|名字|是哪/.test(s))return rank[0]+'是 '+label(target)+'，'+(stateName(target.status)||'状态未知')+'。'
  if(names.length>1)return '你提到了多个会话，请指定一个会话再问。'
  if(!target&&/这[个条](?:会话|任务|项目)|本轮|这一轮|它的|它在|刚才的回复|^总结一下$/.test(s)&&!prior)return '请先选择要问的会话，也可以直接说会话名。'
  if(target&&/进度|还在跑|状态|运行中吗|在运行吗|还在运行|跑完|做完|完成了|结束了|做得怎么样|进展/.test(s)){
    const snap=await api.progress(target.id)
    signal.throwIfAborted()
    if(snap.permission)return label(target)+' 正在等待授权，请到手机或电脑处理。'
    const statusOnly=s.replace(command(label(target)),'').replace(/(?:现在|当前|目前|这个|这项|这轮|本轮|那个|它|的|会话|任务|项目|工作|已经|还|是否|是不是|有没有|在|正在|到底|最新)/g,'')
    if(/^(?:进度|状态|进展|跑完|运行|运行中|跑|做完|完成|结束)(?:了|吗|没|没有|如何|怎么样|怎样|多少)*$/.test(statusOnly))
      return label(target)+' 的任务'+(snap.status||'状态未知')+'。'
  }
  const lines=desk.lastView?.lines||[]
  if(/^(?:读|念|朗读|播报)/.test(s)&&lines.length&&!rank&&!names.length){
    return lines.filter(l=>!l.style?.endsWith('meta')).map(l=>l.text).join(' ')
  }
  const external=target&&target.id!==current?.id
  const base=target?(external||!desk.messages.length?await api.recent(target.id):desk.messages):[]
  signal.throwIfAborted()
  const selected=external?0:desk.messages[desk.message]?.round??0
  const round=/上一轮/.test(s)?selected+1:/最新|刚刚/.test(s)?0:selected
  const messages=base.filter(m=>(m.round??0)===round).slice(0,3).map(message)
  const page=external?'':lines.map(l=>l.text).join(' ')
  const context={page:desk.screen,session:target?visibleRow(target):null,messages,
    capabilities:{longTermMemory:desk.memoryInfo||false,sessionManagement:api.simulated?'仅当前测试中可新建和改名，重置后恢复':'只能操作已有会话，请在电脑端新建或改名'},
    visible:scrub(page,450),sessions:target?[]:rows.slice(0,16).map(visibleRow)}
  if(recent&&!external)context.lastOperation={status:recent.status,simulated:recent.simulated}
  if(desk.pending?.kind==='send'&&!external)context.draft={status:'尚未发送，正在核对',text:scrub(desk.pending.text,180)}
  return respond(desk,text,context,prior?.targetId===target?.id?prior:null,guide,signal)
}
async function respond(desk,text,context,prior,guide,signal){
  const pair=turn=>({question:scrub(turn.question,150),answer:scrub(turn.answer,140)})
  if(prior?.earlier&&desk.now()-prior.earlier.at<90000)context.earlier=pair(prior.earlier)
  if(prior)context.previous=pair(prior)
  const answer=await guide.answer(text,context,signal)
  // A read-only reply is not a receipt. In particular a polite request
  // misclassified as a question must never yield invented side effects.
  const claim=command(answer)
  if(/(?:我(?:现在|这就|马上|来|将|可以)?(?:帮你|为你|替你)|(?:已|已经|刚刚|刚才)(?:经|帮你|为你|替你)?)(?:把.{1,16})?(?:新建|创建|改名|改成|重命名|删除|添加|发送|提交|停止|关闭)|(?:新建|创建|改名|重命名|删除|添加)(?:会话)?(?:成功|完成|好了|了)/.test(claim)){
    return '这次只做了问答，没有执行操作。请告诉我具体要做什么。'
  }
  return answer
}
