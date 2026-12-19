import {randomUUID} from 'node:crypto'
import {basename} from 'node:path'

const compact=s=>String(s||'').replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim()
const chars=s=>Array.from(compact(s))
function clip(s,n=15){
  const a=chars(s)
  return a.length>n?a.slice(0,n-1).join('')+'…':a.join('')
}
export const command=s=>compact(s).replace(/[\s，。,.！!？?、：:]/g,'').toLowerCase()
// Shared by routing and preview approval. A model proposal is never a
// confirmation. Check question punctuation on the original utterance too.
export const approveDraft=/^(?:我说)?(?:(?:好的?|嗯|可以)[啊呀]?)?(?:确认发送|可以(?:发送|发出去)了|(?:可以|请)?(?:发送|发出去)[吧啊呀]?)$/
const next=/^(下一个|下一条|下一页|下一个会话|往后)$/
const prev=/^(上一个|上一条|上一页|上一个会话|往前)$/
export function ordinal(s){
  const m=s.match(/^(?:选择|选中|选|打开|切换到|进入)?第?([零〇一二两三四五六七八九十\d]{1,3})(?:个|号|条)?(?:会话)?$/)
  if(!m)return -1
  const v=m[1].replace(/两/g,'二')
  const num=x=>/^\d+$/.test(x)?Number(x):'零一二三四五六七八九'.indexOf(x)
  const [a,b]=v.split('十')
  return v.includes('十')?(a?num(a):1)*10+(b?num(b):0):num(a)
}
function lines(text){
  // The full recognized instruction must be viewable before sending.
  const buf=chars(text), pages=[]
  for(let i=0;i<buf.length;i+=45){
    const page=[0,15,30].map(n=>buf.slice(i+n,i+n+15).join(''))
    pages.push(page)
  }
  return pages
}
function tag(t){return clip(t.panes?.[0]?.session||basename(t.cwd||'')||'会话',8)+' #'+t.id.slice(-5)}
function label(t){return clip(t.display||t.name||basename(t.cwd),24)}
function state(t){
  return ({idle:'空闲',active:'运行中',systemError:'异常',notLoaded:'已卸载'})[t.status?.type]||'待检查'
}
export {clip,compact,lines,tag,label,state}
export class VoiceDesk {
  constructor({api,publish,end,now=Date.now}){
    Object.assign(this,{api,publish,end,now})
    this.rows=[]
    this.current=null
    this.index=0
    this.closed=false
    this.nonce=''
  }
  close(){
    this.closed=true
    this.nonce=''
    this.reset()
  }
  reset(){
    this.pending=null
    this.pages=null
    clearTimeout(this.timer)
  }
  show(title,rows=[],action='轻触结束 · 说「切换会话」',tap='end',badge='编程'){
    if(this.closed)return
    this.nonce=randomUUID()
    this.tap=tap
    this.shown=this.now()
    const extra={}
    for(let i=3;i<rows.length&&i<9;i++)extra['line'+(i+1)]=rows[i]
    this.publish({title,line1:rows[0]||'',line2:rows[1]||'',line3:rows[2]||'',...extra,
      action,badge,nonce:this.nonce,tap})
  }
  async open(){
    this.reset()
    this.current=null
    this.show('同步会话',['正在读取会话列表'])
    const all=await this.api.list()
    if(this.closed)return
    this.rows=this.ordered(all)
    this.index=0
    this.browse()
  }
  ordered(rows){return rows.slice().sort((a,b)=>b.updatedAt-a.updatedAt)}
  browse(){
    if(!this.rows.length)return this.show('暂无会话',['请先在电脑上打开 Codex','说「刷新列表」'])
    const t=this.rows[this.index]
    this.show('会话 '+(this.index+1)+' / '+this.rows.length,[label(t),tag(t)+' · '+state(t),'说「下一个」或「第二个」'],
        '轻触选中 · 滑动切换','select','选择')
  }
  selected(title='已选中'){
    this.reset()
    this.show(title,[tag(this.current),label(this.current),'说「发送」加上你的指令'])
  }
  target(t){return tag(t)}
  select(index){
    if(index<0||index>=this.rows.length)return this.browse()
    this.index=index
    this.current=this.rows[index]
    this.selected()
  }
  move(dir){
    if(this.pending)return this.selected('已取消')
    if(this.pages){
      this.page=Math.max(0,Math.min(this.pages.length-1,this.page+dir))
      return this.replyPage()
    }
    if(!this.current && this.rows.length){
      this.index=(this.index+dir+this.rows.length)%this.rows.length
      this.browse()
    }
  }
  replyPage(){
    this.show('最近回复',this.pages[this.page],'滑动翻页 · 轻触返回','back',(this.page+1)+'/'+this.pages.length)
  }
  preview(kind,text,turnId){
    this.reset()
    if(chars(text).length>180)return this.selected('请分成短指令')
    this.pending={kind,text,turnId,id:this.current.id,pages:lines(text),page:0,
      requestId:randomUUID(),expires:this.now()+30000}
    this.timer=setTimeout(()=>{if(this.pending)this.selected('确认已过期')},30000)
    this.timer.unref?.()
    this.previewPage()
  }
  previewPage(){
    const p=this.pending
    const more=p.page+1<p.pages.length
    const title=p.kind==='stop'?'停止任务':('确认发送'+(p.pages.length>1?' '+(p.page+1)+'/'+p.pages.length:''))
    this.show(title,p.pages[p.page],more?'轻触看下一页 · 滑动取消':
      (p.kind==='stop'?'轻触停止 · 滑动取消':'轻触发送 · 滑动取消'),more?'more':'confirm',
      (this.index+1)+' · '+tag(this.current))
  }
  async gesture({nonce,dir=0}){
    if(this.closed||!nonce||nonce!==this.nonce)return
    if(dir===1||dir===-1)return this.move(dir)
    if(this.tap==='select')return this.select(this.index)
    if(this.tap==='back')return this.selected('已返回')
    if(this.tap==='end')return this.end()
    const p=this.pending
    if(!p||this.current?.id!==p.id||this.now()-this.shown<850)return
    if(this.now()>p.expires)return this.selected('确认已过期')
    if(this.tap==='more'){
      p.page++
      return this.previewPage()
    }
    if(this.tap!=='confirm')return
    this.reset()
    this.submitting(p)
    const t=(await this.api.list()).find(t=>t.id===p.id)
    if(this.closed)return
    if(!t||t.cwd!==this.current.cwd||t.name!==this.current.name||t.display!==this.current.display)return this.selected('会话已变化')
    try{
      if(p.kind==='stop'){
        const result=await this.api.stop(p.id,p.turnId,()=>!this.closed)
        return result?this.stopped(t):this.selected('轮次已变化')
      }
      const result=await this.api.send(p.id,p.text,p.requestId,()=>!this.closed)
      const title=({started:'已启动',queued:'已排队',dequeued:'已出队'})[result.status]
      if(title)return this.receipt(title,t,p)
    }catch{}
    this.show('投递未确认',[this.target(t),'请在原会话核对','请勿重复发送'])
  }
  submitting(){
    this.show('正在提交',[this.target(this.current),'请勿重复发送'])
  }
  stopped(){return this.selected('已请求停止')}
  receipt(title,t){
    this.show(title,[this.target(t),label(t),'说「查看进度」或「查看回复」'])
  }
  speechStart(){
    // A new utterance invalidates the previous write, even before final ASR.
    if(this.pending)this.selected('已取消')
  }
  async spoken(text){
    if(this.closed)return
    const raw=compact(text),s=command(raw)
    if(!s)return
    if(this.pending)this.selected('已取消')
    if(/^(退出|结束|退出编程|结束编程|断开连接|关闭编程|返回聊天)$/.test(s))return this.end()
    if(/^(列出会话|查看会话|会话列表|切换会话|返回列表|刷新|刷新列表|换个会话)$/.test(s))return this.open()
    if(next.test(s))return this.move(1)
    if(prev.test(s))return this.move(-1)
    if(!this.current){
      if(/^(选择|选中|选中当前|选择当前|就这个)$/.test(s))return this.select(this.index)
      const n=ordinal(s)
      if(n>0)return this.select(n-1)
      return this.browse()
    }
    if(/^(取消|算了|重新输入|返回|不发送|不要发送)$/.test(s))return this.selected('已取消')
    const id=this.current.id
    if(/^(查看进度|查询进度|任务进度|进度|查看状态|状态|查看回复|最新回复|最近回复|停止任务|中断任务)$/.test(s)){
      this.reset()
      const snap=await this.api.status(id)
      if(this.closed)return
      if(/回复/.test(s)){
        if(snap.queued)return this.selected('指令仍在排队')
        if(!snap.reply)return this.selected('暂无最终回复')
        this.pages=lines(snap.reply)
        this.page=0
        return this.replyPage()
      }
      if(/任务$/.test(s)){
        if(!snap.running||!snap.turnId)return this.selected('没有运行中任务')
        return this.preview('stop','中断当前运行的任务？',snap.turnId)
      }
      return this.show(snap.permission?'等待授权':snap.queued?'指令排队中':snap.running?'运行中':snap.status,
        [this.target(this.current),label(this.current),snap.permission?'请回手机或电脑处理':'说「查看回复」读最新结果'])
    }
    const m=raw.match(/^(?:请)?(?:发送|发给(?:代码助手|codex)|下达指令)[，,。.!！：:\s]*(.+)$/i)
    if(m&&command(m[1]))return this.preview('send',m[1])
    this.selected('请先说「发送」')
  }
}
