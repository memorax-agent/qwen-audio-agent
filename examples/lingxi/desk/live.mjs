import {grid,conversation,pages,wrap,aliases,stateName,turnName} from './reader.mjs'
import {basename} from 'node:path'
import {VoiceDesk,clip,compact,command,ordinal,lines,label} from './actions.mjs'

const forward=/^(下一页|下一组|翻页|往后翻|向后翻|继续看|继续)$/
const backward=/^(上一页|上一组|往前翻|向前翻)$/
const program=/^(?:请)?(?:打开|进入|切换到|切到|回到|返回|启动)?(?:灵犀)?(?:编程|编程模式|代码助手|codex|会话列表)(?:了)?$/
const chat=/^(?:请)?(?:打开|进入|切换到|切到|回到|返回|开始)?(?:聊天|聊天模式|普通聊天|语音聊天)(?:吧|了)?$/
const list=/^(?:列出会话|查看会话|选会话|重新选择会话|换一换|换一个|刷新|刷新列表|会话|列表|(?:切换|换|切换到|换到|选择)(?:一下)?(?:另?一?个|其他|别的)?(?:会话|对话)|(?:回到|回|打开|查看|返回|切到|切换到|显示)(?:会话)?列表|退出(?:这个|当前)?会话)$/
const leave=/^(?:退出|退出灵犀|关闭灵犀|结束对话|结束聆听|停止收音|停止录音|停止聆听|关闭麦克风|退出语音|断开连接|结束语音)$/
const cancel=/^(?:取消|算了|重新输入|返回|不发送|不要发送|取消发送|撤销)$/
const withPages=(i,n)=>n>1?'  '+(i+1)+'/'+n:''
const resume=/^(?:我)?(?:想)?(?:接着看|继续看|切回|回到|返回|打开|看看)?(?:刚才|之前|上次)(?:的)?(?:那个|这个)?(?:项目|会话|对话)$/
const summarize=/^(?:给我|帮我)?(?:总结|概括|归纳|提炼|简述|小结|看摘要|看总结|说说重点)(?:一下|下)?(?:本轮|这段|这个|最近的?)?(?:对话|会话|回复|内容|结果|重点)?$/
const progress=/^(?:查看|查询|看|看看|查)?(?:一下)?(?:进度|任务进度|状态|任务状态|当前进度)$/
const navActions={nextPage:'下一页',previousPage:'上一页',firstPage:'首页',lastPage:'最后一页',
  older:'上一条',newer:'下一条',olderTurn:'上一轮',newerTurn:'下一轮',
  nextSession:'下一个会话',previousSession:'上一个会话',back:'返回'}

// Conversation fillers apply only to read-only navigation. Never use this
// normalization to match approval, submission, interruption or mode changes.
function navigation(s){
  return s.replace(/^(?:好的|好吧|可以的|可以|能不能|能否|麻烦你|麻烦|好|嗯|呃|那就|那么|那|就|请你|请|帮我|给我|让我们|咱们|让我|我们|来|我想要|我想|我需要|也|接下来|先|再)*/,'')
    .replace(/^看一看/,'看看')
    .replace(/(?:可以吗|好吗|行吗|吗|嘛)$/,'')
    .replace(/(?:sessions?|回话|绘画|会画|汇话)/g,'会话')
}
function requestedPage(s,count){
  const target=s.replace(/^(?:跳转到|跳到|翻到|转到|打开|看|去|回到)/,'')
  if(/^(最后一页|末页|尾页)$/.test(target))return count
  if(target==='首页')return 1
  const m=target.match(/^第?([一二两三四五六七八九十零〇\d]{1,3})页$/)
  return m?ordinal(m[1]):null
}
function lookup(s){
  const request=s.replace(/^(?:查看|看看|看|查|打开|显示|读|切换到|切到|换到)(?:一下|下)?/,'')
  const role=/(?:回复|回答|答复|结果)$/.test(request)?'回复':/(?:提问|问题)$/.test(request)?'你':'对话'
  const target=request.replace(/的?(?:最近的?|最新的?|具体的?)?(?:内容|记录|提问|问题|回复|回答|答复|结果)$/,'')
  const n=ordinal(target.replace(/^(?:会话|对话)/,'').replace(/对话$/,'会话'))
  if(n>0)return {number:n,role}
  if(/^(?:这边的|当前的?|现在的?|这个|这一条|本次|本)?(?:会话|对话|聊天记录)$/.test(target)
      ||/^(?:这个|当前|这一条)$/.test(target)
      ||(!target&&request))return {role}
  return null
}

// A status is a property of a row, not a topic in its transcript. Accept
// both “空闲的第一个会话” and “第一个空闲会话” before any semantic search.
export function statusRequest(nav){
  const request=nav.replace(/^(?:请)?(?:查看|看看|看|查查|查|找找|找|打开|进入|显示|列出|只看|选择|选中|选|切换到|切到|换到|切换)(?:一下|下)?/,'')
  const status=request.match(/空闲|空弦|闲着|空着|正在运行|运行中|在运行|运行|正在跑|还在跑|等待授权|待授权|等待输入|待输入|异常/)
  if(!status)return null
  const state=/^(空闲|空弦|闲着|空着)$/.test(status[0])?'空闲':
    /运行|在跑/.test(status[0])?'运行中':status[0].replace('等待','待')
  const suffix=request.match(/(?:的)?(?:最新的?|最近的?)?(回复|回答|答复|结果|进度|状态|提问|问题|摘要|总结|详情|内容)$/)
  const action=({回复:'reply',回答:'reply',答复:'reply',结果:'reply',进度:'progress',状态:'progress',
    提问:'question',问题:'question',摘要:'summary',总结:'summary',详情:'details'})[suffix?.[1]]||'open'
  const target=suffix?request.slice(0,suffix.index):request
  const rank=target.replace(status[0],'').replace(/(?:会话|对话|列表|状态|里面|之中|的|里|中)/g,'')
  if(!rank&&/(会话|对话)/.test(target))return {state,action,number:null}
  if(/^最后一?个$/.test(rank))return {state,action,number:'last'}
  if(!/^第?[零〇一二两三四五六七八九十\d]{1,3}(?:个|号|条)?$/.test(rank))return null
  // ASR can duplicate a syllable in e.g. “第二二个”. Never treat an
  // unparseable numeral (ordinal returns -1) as a request for the last row.
  const n=rank.replace(/^第([一二两三四五六七八九])\1个$/,'第$1个')
  const valid=/^第?(?:\d{1,3}|[一二两三四五六七八九]|[一二两三四五六七八九]?十[一二两三四五六七八九]?)(?:个|号|条)?$/.test(n)
  return {state,action,number:valid?ordinal(n):0}
}

// V9 is always listening in the foreground. Only explicit UI requests may
// start a lookup. Do not turn incidental remarks into model navigation.
export function navigationRequest(s,selected){
  const mode=s.replace(/[啊呀吧啦了呢哦哈]+$/,'')
  const nav=navigation(mode)
  if(!nav||/^(这个|那个|就这样|继续|算了|一会|行|好|对)$/.test(nav))return false
  if(statusRequest(nav))return true
  if(leave.test(mode)||chat.test(mode)||program.test(nav)||list.test(nav)||resume.test(nav)||
     forward.test(nav)||backward.test(nav)||summarize.test(nav)||progress.test(nav)||
     requestedPage(nav,1)!==null)return true
  if(/^(帮助|怎么用|指令|使用说明|能做什么|怎么操作|返回|返回会话|退出聊天|退出编程|聊天模式|刷新对话|回到底部|回到最新|最新消息|最新对话|详情|会话信息|当前是哪个会话|这是哪个会话|我在哪个会话|原文|上一条|下一条|上一个|下一个|下一批|更早|更晚|往前|往后|上一轮|下一轮|停止任务|中断任务|停止录音|退出灵犀|关闭麦克风|关闭灵犀)$/.test(nav))return true
  const query=lookup(nav)
  if(query?.number)return !selected||!/^[零〇一二两三四五六七八九十\d]+$/.test(nav)
  if(/^(?:请)?(?:切换到|换到|切到|切回|打开|进入|选择|选第|上一个会话|下一个会话)/.test(nav))return true
  if(/^(?:查看|看|看看|显示|读|读一下|查|回到|返回)(?:一下|下)?(?:原文|这个|最新|最近|具体|前|上一|下一|第|当前|历史|对话|会话|提问|我的|问题|聊天记录|内容|记录|详情|回复|答复|回答|结果|进度|状态)/.test(nav))return true
  // Allow conversational word order for a deliberate request or direct question.
  if(/^(?:请|麻烦|帮我|给我|让我|能否|能不能|我想|我需要|找|搜|看看|查看|查询|跳到|回到|返回|把|切换|换个|总结|概括|上一|下一|刚才|上次|之前|还在跑|它|现在|这个|当前|到底|有没有|做完|完成|跑完|进展|灵犀)/.test(s)&&
     /会话|对话|项目|任务|进度|状态|跑得|跑完|还在跑|结束了|做完|完成|进展|回复|答复|回答|结果|列表|切到|切换|打开|摘要|概括|总结|重点|翻页|一页|一轮|原文|内容|session|codex/.test(s))return true
  return /(?:跑完了没|做完了没|完成了吗|还在跑吗|有答复吗|跑得怎么样|进度如何|太长了.*重点)/.test(s)
}

export class LiveDesk extends VoiceDesk {
  constructor(options){
    super(options)
    this.layout=grid(options.version)
    this.dense=options.version===8
    this.chat=options.chat
    this.guide=options.guide
    this.trail=[]
    this.inChat=false
    this.messages=[]
  }
  interruptLookup(){this.lookupController?.abort()}
  close(){clearTimeout(this.followTimer);this.interruptLookup();super.close()}
  get screen(){
    return this.inChat?'普通聊天':this.choices?'选择候选':!this.current?'会话列表':
      this.reading?'正在看'+(this.messages[this.message]?.role==='你'?'提问':'回复'):'已选会话'
  }
  async withGuide(task){
    if(this.closed)return
    const controller=new AbortController()
    this.lookupController=controller
    try{await task(controller.signal)}
    catch{
      if(this.closed)return
      this.decide?.(controller.signal.aborted?'interrupted':'guideError')
      if(controller.signal.aborted){
        if(this.current)this.selected('已停止查找')
        else if(this.inChat)this.show('随便聊聊',['直接说话，可以插话'],'说「打开编程」返回','ignore','聊天')
        else this.browse()
        return
      }
      this.leaveChat()
      this.show('暂时无法理解',['仍可说「换会话」','「看回复」或「查看进度」'],'帮助 · 换会话 · 退出灵犀')
    }finally{if(this.lookupController===controller)this.lookupController=null}
  }
  leaveChat(){
    if(this.inChat)this.chat('clear')
    this.inChat=false
  }
  ordered(rows){
    return rows.slice().sort((a,b)=>Number(!!b.panes?.length)-Number(!!a.panes?.length)
      ||Number(b.status?.type==='active')-Number(a.status?.type==='active')
      ||(b.updatedAt||0)-(a.updatedAt||0))
  }
  async ensureRows(){
    if(!this.rows.length)this.rows=this.ordered(await this.api.list())
  }
  focus(index){
    this.leaveChat()
    this.desired=null
    this.choices=null
    this.reset()
    this.index=index
    this.current=this.rows[index]
    this.trail=[this.current.id,...this.trail.filter(id=>id!==this.current.id)].slice(0,3)
    this.messages=[]
    this.reading=this.overlay=false
  }
  async resumePrevious(){
    await this.ensureRows()
    const previous=this.trail.find(id=>id!==this.current?.id)
    const index=this.rows.findIndex(t=>t.id===previous)
    if(index>=0)return this.select(index)
    this.show('没有上一个会话',['说「换会话」重新选择'],'帮助 · 换会话 · 聊天')
  }
  async checkProgress(){
    this.reading=this.overlay=false
    if(!this.api.progress)return super.spoken('查看进度')
    const t=this.current
    this.show(label(t),['正在读取任务状态'],'换会话 · 看回复')
    try{
      const snap=await this.api.progress(t.id)
      if(this.closed||this.current!==t)return
      const result=snap.status==='已完成'&&snap.answer
      const detail=result?'结果  '+result:snap.question?'任务  '+snap.question:'暂无文字提问'
      const rows=wrap(clip(detail,this.layout.width*(this.layout.height-(snap.permission?1:0))),this.layout.width)
      if(snap.permission)rows[this.layout.height-1]='请到手机或电脑处理授权'
      this.show(snap.status,rows,'看回复 · 总结一下 · 换会话','ignore',this.destination)
    }catch{this.selected('暂时读不到进度')}
  }
  async brief(signal){
    const t=this.current
    this.show(clip(label(t),13),['正在提取本轮重点'],'说「看回复」看原文','ignore','整理中')
    const source=this.reading?this.messages[this.message]:null
    const messages=source?this.messages:await this.api.recent(t.id)
    signal.throwIfAborted()
    const at=source?.round??0
    const group=messages.filter(m=>(m.round??0)===at)
    const q=group.find(m=>m.role==='你')?.text||''
    const a=group.find(m=>m.role==='回复')?.text||''
    if(!q&&!a)return this.selected('最近没有文字问答')
    const text=await this.guide.summarize(q,a,signal)
    signal.throwIfAborted()
    if(this.closed||this.current!==t)return
    this.messages=messages
    this.reading=true
    if(!source)this.thread=false
    this.message=source?this.message:Math.max(0,messages.findIndex(m=>(m.round??0)===at&&m.role===(a?'回复':'你')))
    if(!source)this.page=0
    const title=at===0?'本轮':at===1?'上一轮':at+'轮前'
    this.overlay=true
    this.show(clip(label(t),13),wrap(clip(text,this.dense?180:45),this.layout.width),'看原文 · 查看进度 · 换会话','ignore',title+(a?'摘要':'提问摘要'))
  }
  chooseFromList(action,prompt='想看哪一个？',index=0){
    this.leaveChat()
    this.reset()
    this.current=this.choices=null
    this.desired=action
    this.reading=this.overlay=false
    this.messages=[]
    this.index=index-index%this.layout.height
    this.browse(prompt)
  }
  candidates(indices,action){
    this.decide?.('candidates')
    this.leaveChat()
    this.reset()
    this.desired=null
    this.reading=this.overlay=false
    this.messages=[]
    this.current=null
    this.index=0
    this.choices={indices,action}
    this.show('你指哪一个？',indices.map((n,i)=>(i+1)+'   '+clip(label(this.rows[n]),15)),
      '说「第一个」或「列表」','ignore','匹配到 '+indices.length+' 个')
  }
  async applyRead(action,index,signal){
    if(!Number.isInteger(index)||!this.rows[index])return this.show('没找到这个会话',['说「列表」重新选择'],'列表 · 帮助 · 聊天')
    if(action==='open'||action==='reply')return this.select(index,action==='reply'?'回复':'对话')
    if(this.current!==this.rows[index])this.focus(index)
    if(action==='progress')return this.checkProgress()
    if(action==='details')return this.details()
    if(action==='summary'&&this.guide){
      if(signal)return this.brief(signal)
      return this.withGuide(s=>this.brief(s))
    }
    return this.read('你')
  }
  lookupMiss(action){
    this.decide?.('missing')
    if(this.quietRouting&&!this.inChat){
      this.outcome='没找到 · 说编号'
      return
    }
    return this.chooseFromList(action,'未找到，请说编号')
  }
  async selectByStatus({state,number,action}){
    const matching=rows=>rows.filter(t=>stateName(t.status)===state)
    const shown=!this.current&&!this.inChat&&!this.choices&&this.rows.length
    const pick=rows=>number==='last'?rows.at(-1):number>0?rows[number-1]:null
    const previous=shown&&pick(matching(this.rows))
    const desired=this.desired
    let fresh
    try{fresh=this.ordered(await this.api.list())}
    catch{this.decide?.('readError');return this.show('暂时读不到状态',['请说「刷新列表」重试'],'刷新列表 · 换会话')}
    if(this.closed)return
    const matches=matching(fresh)
    const target=pick(matches)
    this.rows=fresh
    if(!matches.length||number===0||number!==null&&!target)this.decide?.('missing')
    if(!matches.length)return this.chooseFromList(null,'没有'+state+'会话')
    if(number===0)return this.chooseFromList(null,'请重说会话编号')
    if(number===null){
      this.rows=matches
      return this.chooseFromList(action==='open'?null:action,state+'会话')
    }
    if(!target)return this.chooseFromList(null,'只有 '+matches.length+' 个'+state+'会话')
    if(previous&&previous.id!==target.id)return this.chooseFromList(null,'顺序已变，请重新选择')
    return this.applyRead(action==='open'&&desired?desired:action,fresh.indexOf(target))
  }
  async resolveRead(action,target,signal){
    await this.ensureRows()
    signal.throwIfAborted()
    if(!this.rows.length)return this.open()
    let matches=[]
    if(!target){
      if(this.current)matches=[this.index]
      else if(this.rows.length===1)matches=[0]
      else return this.chooseFromList(action,undefined,this.index)
    }else if(target==='@last'){
      const id=this.trail.find(t=>t!==this.current?.id)
      matches=this.rows.flatMap((t,i)=>t.id===id?[i]:[])
    }else{
      const n=ordinal(command(target))
      if(n>0)matches=this.rows[n-1]?[n-1]:[]
      else{
        matches=aliases(this.rows,command(target),command)
        if(!matches.length){
          if(!this.quietRouting||this.inChat)this.show('正在找会话',[clip(target,16),'正在对照标题和最近提问'],'说「列表」查看所有会话')
          const sample=this.rows.slice(0,20)
          const choices=await Promise.all(sample.map(async t=>{
            let topic=''
            if(this.api.topic)try{topic=await this.api.topic(t.id)}catch{}
            return {...t,topic}
          }))
          signal.throwIfAborted()
          matches=await this.guide.find(target,choices,signal)
        }
      }
    }
    signal.throwIfAborted()
    if(matches.length===1)return this.applyRead(action,matches[0],signal)
    if(!matches.length)return this.lookupMiss(action)
    if(matches.length>1&&matches.length<=3)return this.candidates(matches,action)
    this.decide?.('candidates')
    this.chooseFromList(action,'请按编号选择')
  }
  async interpret(raw){
    const quiet=this.quietRouting&&!this.inChat
    if(!this.guide)return quiet?undefined:this.current?this.missed(raw):this.browse('请说会话编号')
    return this.withGuide(async signal=>{
      if(!quiet)this.show('正在理解',[clip(raw,16)],'可以随时说「换会话」','ignore','灵犀')
      let route
      try{route=await this.guide.interpret(raw,this.screen,signal)}
      catch(error){
        if(quiet){
          this.decide?.(signal.aborted?'interrupted':'guideError')
          if(!signal.aborted)this.outcome='理解超时或失败'
          return
        }
        throw error
      }
      const {action,target}=route
      if(quiet&&(signal.aborted||action==='unknown')){
        this.decide?.(signal.aborted?'interrupted':'unmatched')
        return
      }
      signal.throwIfAborted()
      if(action==='list')return target?this.resolveRead('open',target,signal):this.open()
      if(action==='help')return this.help()
      if(['open','reply','summary','details','progress'].includes(action))return this.resolveRead(action,target,signal)
      if(Object.hasOwn(navActions,action)&&!this.inChat)return this.handle(navActions[action],true)
      if(this.inChat)return this.talk(raw)
      if(this.current)return this.missed(raw)
      this.browse('请说会话编号')
    })
  }
  talk(raw){
    this.show('正在回答',lines(raw)[0],'可以直接插话 · 打开编程','ignore','聊天')
    return this.chat('chat',raw)
  }
  show(title,rows=[],action='说「帮助」或「退出灵犀」',tap='ignore',badge='会话'){
    clearTimeout(this.followTimer)
    super.show(title,rows,action,tap,badge)
  }
  receipt(title,t){
    super.receipt(title,t)
    if(title==='已启动'&&this.api.latest&&this.current&&!this.closed){
      const nonce=this.nonce
      this.followTimer=setTimeout(()=>{
        if(!this.closed&&this.nonce===nonce&&!this.pending)this.read('对话')
      },2000)
      this.followTimer.unref?.()
    }
  }
  async open(){
    this.discarded=this.pending?.kind
    this.desired=null
    this.leaveChat()
    this.choices=null
    this.current=null
    this.rows=[]
    this.messages=[]
    this.reading=false
    this.overlay=false
    try{await super.open()}
    catch{this.decide?.('readError');this.show('暂时读不到会话',['可以说「刷新」','也可以说「聊天」'])}
  }
  browse(prompt){
    const count=this.rows.length
    if(!count)return this.show('没有已打开的会话',['电脑上打开 Codex 后','说「刷新」或「聊天」'])
    const size=this.layout.height,start=this.index-this.index%size
    const rows=this.rows.slice(start,start+size).map((t,i)=>{
      const n=start+i+1
      if(!this.dense)return n+'   '+clip(label(t),15)
      const sub=t.name&&t.name!==t.id&&t.name!==label(t)?t.name:''
      const main=n+'  '+clip(label(t),15)+'  '+stateName(t.status)
      return clip(main+(sub?'  ·  '+sub:''),26)
    })
    const page='第 '+(start/size+1)+' 页 / 共 '+Math.ceil(count/size)+' 页'
    const example='说「第'+(start+1)+'个」'
    const hint=this.discarded==='send'?' · 未发送':this.discarded?' · 未停止':''
    this.discarded=null
    this.show(prompt||'选择会话'+hint,rows,example+(start+size<count?' · 下一页':start?' · 上一页':this.dense?'或「打开」加会话名':'')+' · 聊天',
      'ignore',count>size?page:'共 '+count+' 个')
  }
  target(){return '当前会话  '+(this.index+1)}
  get destination(){return (this.index+1)+' · '+clip(label(this.current),10)}
  selected(title='已选中'){
    this.reading=false
    this.overlay=false
    this.reset()
    this.show(title,['当前会话  '+clip(label(this.current),12),'说「看提问」或「看回复」','说「发送」加上指令'],'换会话 · 查看进度 · 帮助','ignore','会话 '+(this.index+1))
  }
  details(){
    this.overlay=true
    const t=this.current
    this.show('会话详情',['名称  '+clip(label(t),13),'目录  '+clip(basename(t.cwd||'')||'未知',13),
      '会话 ID 末五位  '+t.id.slice(-5)],'说「返回」或「换会话」','ignore','会话 '+(this.index+1))
  }
  missed(raw){
    this.decide?.('unmatched')
    this.overlay=true
    this.show('没听懂这句',['听到  '+clip(raw,13),'说「看回复」查看结果','说「换会话」返回列表'],
      '说「返回」继续看 · 帮助','ignore',this.destination)
  }
  async select(index,role='对话'){
    if(index<0||index>=this.rows.length){
      this.decide?.('missing')
      return this.show('没有这个编号',['说 1 到 '+this.rows.length+' 之间的数字','说「列表」看所有会话'])
    }
    this.focus(index)
    await this.read(role)
  }
  async read(role){
    this.reading=false
    this.overlay=false
    const t=this.current
    this.show(clip(label(t),14),['正在读取最近对话'],'说「换会话」返回列表','ignore','会话 '+(this.index+1))
    try{
      const messages=await this.api.recent(t.id)
      if(this.closed||this.current!==t)return
      this.messages=messages
      const pos=messages.findIndex(m=>m.role===role)
      if(!messages.length)return this.selected('最近没有文字问答')
      if(role==='回复'&&pos===-1)return this.selected(messages[0].status==='inProgress'?'任务还在进行':'暂时没有最终回复')
      this.reading=true
      this.thread=role==='对话'
      this.message=Math.max(0,pos)
      this.renderMessage(0)
    }catch{this.decide?.('readError');this.messages=[];this.selected('读取失败，请重试')}
  }
  messagePageCount(){
    return this.thread?conversation(this.messages,this.message,this.layout).parts.length:pages(this.messages[this.message].text,this.layout).length
  }
  renderMessage(page,hint){
    this.overlay=false
    const msg=this.messages[this.message]
    const feed=this.thread?conversation(this.messages,this.message,this.layout):null
    const parts=feed?.parts||pages(msg.text,this.layout)
    this.page=Math.max(0,Math.min(parts.length-1,page))
    const when=turnName(msg.round)
    const kind=msg.role==='你'?'提问':'回复'
    const badge=(feed?.badge||when+kind)+withPages(this.page,parts.length)
    const title=clip(label(this.current),this.dense?22:13)
    const other=msg.role==='你'?'看回复':'看提问'
    const edge=page<0?'已经是第一页':page>=parts.length?'已经是最后一页':''
    const long=this.guide&&msg.role==='回复'&&parts.length>1&&this.page===0
    const move=hint||edge||(this.page+1<parts.length?'下一页':this.page?'上一页':'上一条')
    const nav=feed&&parts.length===1&&!hint&&!edge?'上一轮':move
    this.show(title,parts[this.page],nav+' · '+(feed||long?'总结一下':other)+' · 换会话','ignore',badge)
    if(feed&&this.page===0&&this.message===0&&this.api.latest)this.follow(this.nonce,feed.running)
  }
  // The latest page follows new public messages. A changed nonce means the user
  // left that page. Never replace a preview, older page or another conversation.
  follow(nonce,running){
    if(this.closed||this.nonce!==nonce)return
    this.followTimer=setTimeout(()=>this.refreshLatest(nonce,running),running?3000:8000)
    this.followTimer.unref?.()
  }
  async refreshLatest(nonce,running){
    const t=this.current
    const valid=()=>!this.closed&&!this.locked&&this.nonce===nonce&&this.current===t&&!this.pending
    if(!valid()||!t)return
    try{
      const latest=await this.api.latest(t.id)
      if(!valid())return
      const current=this.messages.filter(m=>m.round===0)
      if(latest.length&&JSON.stringify(latest)!==JSON.stringify(current)){
        const messages=await this.api.recent(t.id)
        if(!valid())return
        if(messages.length){
          this.messages=messages
          this.message=0
          return this.renderMessage(0)
        }
      }
    }catch{/* Keep the last known conversation visible during a transient read failure. */}
    if(valid())this.follow(nonce,running)
  }
  help(){
    this.overlay=true
    const rows=this.inChat?['直接提问，随时插话','「打开」加会话名','「退出灵犀」停录']:this.current?
      ['「总结一下」或「看原文」','「发送」加指令，再确认','「换会话」返回列表']:
      ['说「第二个」按编号选择','或说「打开」加会话名','也能按主题找项目查进度']
    this.show('可以这样说',rows,this.inChat?'继续提问 · 打开编程':'返回 · 聊天 · 退出灵犀','ignore',
      this.current?this.destination:this.inChat?'聊天':'会话列表')
  }
  previewPage(){
    const p=this.pending,more=p.page+1<p.pages.length
    const stop=p.kind==='stop'
    this.show((stop?'停止当前任务':'核对指令')+withPages(p.page,p.pages.length),p.pages[p.page],
      more?'说「下一页」或「取消」':(stop?'说「确认停止」或「取消」':'说「确认发送」或「取消」'),
      more?'more':'confirm',this.destination)
  }
  speechStart(visible=this.nonce){
    this.spokenFor=this.pending?visible:null
  }
  // The live UI has no gesture actions, even during confirmation.
  async gesture(){}
  async confirm(s){
    const p=this.pending
    if(cancel.test(s))return this.selected('已取消')
    if(forward.test(s)||backward.test(s)){
      p.page=Math.max(0,Math.min(p.pages.length-1,p.page+(forward.test(s)?1:-1)))
      return this.previewPage()
    }
    if(this.tap==='confirm'&&s===(p.kind==='stop'?'确认停止':'确认发送')&&
       this.spokenFor===this.nonce){
      this.spokenFor=null
      return super.gesture({nonce:this.nonce})
    }
    this.selected('已取消')
  }
  async spoken(text){
    if(this.closed)return
    try{await this.handle(text)}
    catch{
      this.decide?.('readError')
      this.reset()
      this.show('暂时无法确认',['请检查原会话','不会自动重发'],'说「列表」或「查看进度」')
    }
  }
  async handle(text,localOnly=false){
    const raw=compact(text),s=command(raw)
    if(!s)return
    const mode=s.replace(/[啊呀吧啦了呢哦哈]+$/,'')
    const nav=navigation(mode)
    if(leave.test(mode)||/^(?:退出灵犀|关闭灵犀|停止录音|关闭麦克风)$/.test(nav))return this.end()
    if(chat.test(mode)||mode==='退出编程'){
      this.reset()
      this.desired=null
      this.choices=null
      this.inChat=true
      this.index=0
      this.overlay=false
      this.current=null
      this.rows=[]
      this.messages=[]
      this.reading=false
      this.chat('clear')
      return this.show('随便聊聊',['直接说话，可以插话','说「打开编程」回到会话'],'说「退出灵犀」停录','ignore','聊天')
    }
    if(this.current&&/^(刷新|刷新对话|最新消息|回到最新|回到底部|最新对话|看对话|看会话内容|会话内容)$/.test(nav)){
      this.reset()
      return this.read('对话')
    }
    if(program.test(nav)||list.test(nav)||mode==='退出聊天'){
      return this.open()
    }
    if(this.pending){
      // Page forward/back and explicit confirmation belong to the preview.
      // Any other navigation first discards the pending action.
      if(cancel.test(s)||forward.test(s)||backward.test(s)||/确认|发送|停止|中断|批准|执行/.test(s)||nav==='打开这个')return this.confirm(s)
      this.reset()
    }
    // A late or repeated confirmation must leave the last receipt on screen.
    if(/^(确认发送|确认停止)$/.test(s))return
    if(/^(帮助|怎么用|指令|使用说明|能做什么|怎么操作)$/.test(nav))return this.help()
    if(resume.test(nav))return this.resumePrevious()
    const status=statusRequest(nav)
    if(status)return this.selectByStatus(status)
    const instruction=raw.match(/^(?:请)?(?:发送|发给(?:代码助手|codex)|下达指令)[，,。.!！：:\s]*(.+)$/i)
    if(this.inChat&&!instruction&&!/会话|项目|编程|codex|^(?:打开|切到|切换到|换到|进入|选第|看回复|看提问|查看进度|停止任务|中断任务)/i.test(nav))return this.talk(raw)
    if(this.inChat)await this.ensureRows()
    if(!this.current&&!this.rows.length)return this.chooseFromList(null)
    if(this.choices){
      if(cancel.test(s))return this.open()
      const request=lookup(nav)
      const choice=request?.number||ordinal(nav)
      if(choice>0){
        const {indices,action}=this.choices
        if(choice>indices.length)return this.candidates(indices,action)
        return this.applyRead(request?.role==='回复'?'reply':action,indices[choice-1])
      }
      if(request)return this.candidates(this.choices.indices,request.role==='回复'?'reply':this.choices.action)
      this.choices=null
    }
    if(this.current&&/^(?:看|查看|显示|回到|返回)?原文$/.test(nav)){
      if(this.reading)return this.renderMessage(0)
      return this.read('回复')
    }
    if(summarize.test(nav)&&this.guide)return this.current?this.withGuide(signal=>this.brief(signal)):this.chooseFromList('summary',undefined,this.index)
    if(progress.test(nav))return this.current?this.checkProgress():this.chooseFromList('progress',undefined,this.index)
    if(/^(停止任务|中断任务)$/.test(s)){
      if(!this.current)return this.chooseFromList(null,'请先选择要停止的会话',this.index)
      this.reading=this.overlay=false
      return super.spoken(s)
    }
    if(instruction&&command(instruction[1])){
      if(!this.current)return this.chooseFromList(null,'请先选择发送目标',this.index)
      this.reading=this.overlay=false
      return this.preview('send',instruction[1])
    }
    if(nav==='返回'&&this.overlay){
      this.overlay=false
      if(this.current)return this.reading?this.renderMessage(this.page):this.selected()
      return this.browse()
    }
    // A page number is never a conversation number. Previews are handled
    // above, so this cannot be used to skip the instruction review.
    if(!this.current||this.reading){
      const count=this.current?this.messagePageCount():Math.ceil(this.rows.length/this.layout.height)
      const page=requestedPage(nav,count)
      if(page!==null){
        if(page<1||page>count){
          const hint='共有 '+count+' 页'
          return this.current?this.renderMessage(this.page,hint):this.browse(hint)
        }
        if(this.current)return this.renderMessage(page-1)
        this.index=(page-1)*this.layout.height
        return this.browse()
      }
    }
    const relative=nav.match(/^(?:切换到|切到|换到|打开|切换|换|进入)?(上|下)一?个(?:会话|对话)$/)
    if(relative){
      if(!this.current)return this.chooseFromList(null,'请先选一个会话',this.index)
      const direction=relative[1]==='上'?-1:1
      const next=(this.index+direction+this.rows.length)%this.rows.length
      return this.select(next)
    }
    const query=lookup(nav)
    if(query?.number){
      if(this.desired&&query.role!=='回复'&&this.rows[query.number-1])return this.applyRead(this.desired,query.number-1)
      return this.select(query.number-1,query.role)
    }
    if(query){
      if(this.current)return this.read(query.role)
      if(this.inChat&&this.trail[0]){
        const last=this.rows.findIndex(t=>t.id===this.trail[0])
        if(last>=0)return this.select(last,query.role)
      }
      this.leaveChat()
      // A lone visible row is unambiguous even on the final page. Never
      // silently choose the first of multiple visible projects.
      if(this.rows.length-this.index===1)return this.select(this.index,query.role)
      return this.chooseFromList(query.role==='回复'?'reply':'open',undefined,this.index)
    }
    // A spoken name can navigate only to an exact, unique match in this list.
    const named=nav.match(/^(?:打开|进入|选择|切到|切换到|换到)(.+)$/)
    if(named){
      const matches=aliases(this.rows,named[1],command)
      if(matches.length===1)return this.applyRead(this.desired||'open',matches[0])
      if(matches.length>1){
        return this.chooseFromList(this.desired,'有重名，请说编号',matches[0])
      }
    }
    if(!this.current){
      const dir=forward.test(nav)||/^(下一个|下一批)$/.test(nav)?1:backward.test(nav)||nav==='上一个'?-1:0
      if(!dir)return localOnly?this.browse('请说会话编号'):this.interpret(raw)
      const before=this.index
      const size=this.layout.height
      this.index=Math.max(0,Math.min(Math.floor((this.rows.length-1)/size)*size,this.index+size*dir))
      if(before===this.index)return this.browse(dir>0?'已经是最后一页':'已经是第一页')
      return this.browse()
    }
    if(nav==='返回'||nav==='返回会话')return this.open()
    if(/^(?:(?:查看|看|打开|显示)(?:一下)?)?(?:会话详情|详情|会话信息|这是哪个会话|当前是哪个会话|我在哪个会话)$/.test(nav))return this.details()
    if(/^(?:查看|看|打开|显示|读|读一下)?(?:会话内容|具体内容|对话|内容|历史|记录|聊天记录|历史记录|提问|问题|我的问题|最近提问)$/.test(nav))return this.read('你')
    if(/^(?:查看|看|打开|显示|读|读一下)?(?:最新|最近)?(?:回复|回答|结果)$/.test(nav))return this.read('回复')
    if(this.reading&&(forward.test(nav)||backward.test(nav)))return this.renderMessage(this.page+(forward.test(nav)?1:-1))
    if(this.reading&&/^(上一条|下一条|上一个|下一个|更早|更晚|往前|往后|上一轮|下一轮)$/.test(nav)){
      const step=/^(上|更早|往前)/.test(nav)?1:-1
      let i=this.message+step
      if(nav.endsWith('轮')){
        if(this.thread){
          const target=(this.messages[this.message].round??0)+step
          i=this.messages.findIndex(m=>m.round===target)
        }else while(this.messages[i]&&this.messages[i].role!==this.messages[this.message].role)i+=step
      }
      if(!this.messages[i])return this.renderMessage(this.page,step>0?'已到最早':'已是最新')
      if(!nav.endsWith('轮'))this.thread=false
      this.message=i
      return this.renderMessage(0)
    }
    if(cancel.test(s))return this.selected('已取消')
    return localOnly?this.missed(raw):this.interpret(raw)
  }
  answer(event){
    if(!this.inChat||this.closed)return
    if(event.unavailable)this.show('聊天服务暂不可用',['稍后可以直接再问'],'说「打开编程」返回')
    if(event.answer)this.show('语音回答',wrap(clip(event.answer,this.layout.height*this.layout.width),this.layout.width),'继续说话 · 打开编程','ignore','聊天')
  }
}
