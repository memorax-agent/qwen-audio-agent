// In-memory sessions. There is deliberately no reference to a Codex client.
import {sessionKey} from '../session-names.mjs'
const catalog=[
  ['talk','眼镜录音与播放','active','测试连续录音，检查播放时有没有丢帧。','正在对比室内和户外录音。'],
  ['mem2','长期记忆检索','idle','上一次的召回测试结果怎么样？','模拟测试共 120 条，正确召回 108 条。\n【下一步】\n- 检查相近会话名\n- 回放未命中的样本'],
  ['mem','记忆模块基线','idle','看一下基线结果。','基线组已跑完，正在等待对照实验。'],
  ['train','训练任务跟踪','active','检查训练进度。','本轮训练还在进行中。'],
  ['layout','眼镜排版测试','idle','验证分页和长文本阅读体验。',Array.from({length:18},(_,i)=>(i+1)+'. 第 '+(i+1)+' 段内容，用于验证换页和返回。').join('\n')],
  ['demo','语音指令演示','idle','怎样测试一条指令？','先说一句话，再用相同文字重测，可以分开检查语音识别与会话选择。'],
  ['mem3','记忆整理实验','idle','整理实验记录。','已完成第三组模拟数据的整理。']
]
export function simulatedSessions(clock=Date.now){
  const time=clock()
  const items=catalog.map(([name,title,type,q,a],i)=>({
    id:'simulation-'+i,display:name,name:title,cwd:'/sample/'+name,panes:[{session:name}],
    status:{type},updatedAt:Math.floor(time/1000)-[30,300,1800,860,2700,3500,5050][i],
    q,a
  }))
  const get=id=>{
    const row=items.find(r=>r.id===id)
    if(!row)throw Error('unknown fixture')
    return row
  }
  const history=new Map()
  for(const r of items){
    const at=r.updatedAt*1000
    history.set(r.id,[
      {role:'回复',text:'已准备好 '+r.display+' 的对照数据。',at:at-300000,round:1,status:'completed'},
      {role:'你',text:'先准备一组测试数据。',at:at-302000,round:1,status:'completed'}
    ])
  }
  function recent(id){
    const r=get(id),running=r.status.type==='active',at=r.updatedAt*1000
    if(!r.q)return []
    const status=running?'inProgress':r.stopped?'interrupted':'completed'
    return [
      ...running?[]:[{role:'回复',text:r.a,at,round:0,status}],
      {role:'你',text:r.q,at:r.sentAt??at-24000,round:0,status,...(running?{update:r.a,updateAt:at}:{})},
      ...history.get(id)
    ]
  }
  return {
    simulated:true,
    // No shell, remote API or persistence. Rename keeps message history and
    // the stable id. A blank thread has no fabricated question or answer.
    create(name){
      if(items.some(r=>sessionKey(r.display)===sessionKey(name)))throw Error('duplicate')
      const id='simulation-'+items.length
      items.push({id,display:name,name:'',cwd:'/sample/'+name,panes:[{session:name}],
        status:{type:'idle'},updatedAt:clock()/1000,q:'',a:''})
      history.set(id,[])
      return id
    },
    rename(id,name){
      if(items.some(r=>r.id!==id&&sessionKey(r.display)===sessionKey(name)))throw Error('duplicate')
      const r=get(id)
      r.display=name
      r.panes=[{session:name}]
      r.updatedAt=clock()/1000
      return id
    },
    list:async()=>items.map(({q,a:_answer,...r})=>({...r,empty:!q,status:{...r.status}})),
    topic:async id=>get(id).q,
    recent:async id=>recent(id),
    progress:async id=>{const r=get(id);return {status:!r.q?'尚无任务':r.status.type==='active'?'运行中':'已完成',question:r.q,answer:r.a}},
    status:async id=>({running:get(id).status.type==='active',turnId:'test-turn'}),
    send:async(id,text,requestId,live)=>{
      if(!live())throw Error('closed')
      const r=get(id)
      history.set(id,recent(id).filter(m=>m.round<9).map(m=>({...m,round:m.round+1})))
      r.q=text;r.a='模拟发送成功。没有调用真实的 Codex。';r.status.type='idle'
      r.sentAt=clock();r.updatedAt=r.sentAt/1000;r.stopped=false
      return {status:'started'}
    },
    stop:async(id,turn,live)=>{
      if(!live()||turn!=='test-turn')return false
      const r=get(id)
      r.status.type='idle';r.a='已停止模拟任务。';r.stopped=true
      return true
    }
  }
}
