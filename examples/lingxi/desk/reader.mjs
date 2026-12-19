import {compact,clip} from './actions.mjs'

// Fit the actual text grid. Keep the fixed confirmation pages independent.
export const grid=version=>version===8?{width:25,height:9}:{width:15,height:3}
export function wrap(text,width){
  const a=Array.from(compact(text)),out=[]
  const maxRows=Math.ceil(a.length/width)
  for(let i=0;i<a.length;){
    let to=Math.min(i+width,a.length)
    const min=a.length-(maxRows-out.length-1)*width
    if(to<a.length&&to>min){
      if(a.length-to<=4){
        const split=a.slice(i+Math.floor(width/2),to).findLastIndex(c=>/[，。！；、,!?;\s]/.test(c))
        to=Math.max(min,split>=0?i+Math.floor(width/2)+split+1:to-4)
      }
      while(to>min&&/[，。？！：；、）】”…,!?;:]/.test(a[to]))to--
    }
    out.push(a.slice(i,to).join(''))
    i=to
  }
  return out
}
export function pages(text,{width,height}){
  const chars=Array.from(compact(text)),out=[],cap=width*height
  for(let from=0;from<chars.length;){
    let to=Math.min(from+cap,chars.length)
    if(to<chars.length){
      for(let n=Math.min(to,chars.length-10);n>=from+cap-17;n--){
        if(/[，。！？；、,!?;\s]/.test(chars[n-1])){to=n;break}
      }
    }
    const lines=wrap(chars.slice(from,to).join(''),width)
    if(lines.length)out.push(lines)
    from=to
  }
  return out
}
export const turnName=n=>n>0?(n===1?'上一轮':n+'轮前'):'本轮'
export const stateName=s=>s?.activeFlags?.includes('waitingOnApproval')?'待授权':
  s?.activeFlags?.includes('waitingOnUserInput')?'待输入':
  ({active:'运行中',idle:'空闲',systemError:'异常'})[s?.type]||''
export function conversation(messages,at,layout){
  const {width,height}=layout
  const wide=height>3,round=messages[at].round??0
  const group=messages.filter(m=>(m.round??0)===round)
  const q=group.find(m=>m.role==='你'),reply=group.find(m=>m.role==='回复')
  const status=group[0].status
  const running=status==='inProgress'
  const previous=messages.find(m=>(m.round??0)>round&&m.role==='回复')
  const prefix=wide?'Codex · ':'答  '
  let text=reply?.text,tag=prefix
  let badge=round?turnName(round):({inProgress:'运行中',completed:'已完成',interrupted:'已中断',failed:'运行失败'})[status]||'最近对话'
  const header=[]
  if(q)header.push(...wrap(clip((wide?'你 · ':'你 ')+q.text,width*(wide?2:1)),width))
  if(!reply&&running&&q?.update){
    tag=wide?'进展 · ':'进展 '
    text=q.update
  }else if(!reply&&previous){
    text=previous.text
    tag=turnName(previous.round)+(wide?'回复 · ':'回复 ')
    if(!running&&!round&&status!=='failed'&&status!=='interrupted')badge='暂无本轮回复'
  }
  if(!text){
    text=running?'正在处理，收到回复会自动显示':status==='failed'?'任务运行失败':'这一轮暂无文字回复'
    tag=''
  }
  if(wide&&header.length)header.push('')
  const full=Array.from(compact(tag+text)),cap=(height-header.length)*width
  const first=[...header,...wrap(full.slice(0,cap).join(''),width)]
  const rest=pages(full.slice(cap).join(''),layout)
  // A short exchange leaves room for a preceding answer, clearly labelled.
  if(wide&&round===0&&previous&&(reply||q?.update)&&first.length<=6&&!rest.length){
    const context=wrap(clip(turnName(previous.round)+'回复 · '+previous.text,width*(height-first.length-1)),width)
    first.unshift(...context,'')
  }
  return {parts:[first,...rest],badge,running}
}
export function aliases(rows,value,normalize){
  const names=rows.flatMap((t,i)=>[t.display,...(t.panes||[]).map(p=>p.session)]
    .some(n=>n&&normalize(n)===value)?[i]:[])
  return names.length?names:rows.flatMap((t,i)=>t.name&&normalize(t.name)===value?[i]:[])
}
