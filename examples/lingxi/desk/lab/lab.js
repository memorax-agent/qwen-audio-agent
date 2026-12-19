import {initiate} from './link.js'
import {mount} from './screen.js'
import * as audio from './audio.js'
import {servePort,LinkedSocket} from './relay.js'
import {Receipts} from './progress.js'
import {Tape,sendReport} from './journal.js'

const $=id=>document.getElementById(id)
function node(tag,cls='',text=''){
  const x=document.createElement(tag)
  x.className=cls;x.textContent=text
  return x
}
const paths={
 help:'M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0M9 9a3 3 0 1 1 5 2l-2 2v.5M12 17h.01',
 close:'M6 6l12 12M18 6 6 18',reset:'M3 11a9 9 0 1 1 2 7M3 5v6h6',play:'M6 4v16l14-8z',
 glasses:'M2 14 5 5h2m15 9-3-9h-2m-7 10h4m-12-2h8v2a4 4 0 1 1-8 0zm12 0h8v2a4 4 0 1 1-8 0z',
 back:'M9 5 3 11l6 6M3 11h11q7 0 7 7v1',up:'m6 15 6-6 6 6',down:'m6 9 6 6 6-6',
 list:'M8 6h13M8 12h13M8 18h13M3 6h.2M3 12h.2M3 18h.2',
 mic:'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zm-4 5v1a7 7 0 0 0 14 0v-1M12 18v4',
 stop:'M5 5h14v14H5z',speaker:'M3 9v6h4l6 5V4L7 9zM16 8q4 4 0 8m3-11q7 7 0 14',
 mute:'M3 9v6h4l6 5V4L7 9zM17 10l5 5m-5 0 5-5',
 radar:'M12 3a9 9 0 1 0 9 9m-9-5a5 5 0 1 0 5 5m-5 0 9-9',
 flag:'M5 22V4q3-2 7 0t7 0v10q-3 2-7 0t-7 0',
 test:'M3 12v1m4-5v9m5-14v18m5-14v10m4-6v2',upload:'M12 16V3m-5 5 5-5 5 5M3 15v5h18v-5',
 send:'M3 4 22 12 3 20l3-8zm3 8h16',clear:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
 download:'M12 3v13m-5-5 5 5 5-5M3 15v5h18v-5',text:'M5 5h14v3M5 5v3m7-3v14m-4 0h8',
 check:'m4 13 5 5L20 6',route:'M4 5h4q3 0 4 6t4 7h5m-4 3 4-3-4-3M4 18h3q2 0 3-3m4-8 2-2h5m-4-3 4 3-4 3'
}
function icon(name){
  const s=document.createElementNS('http://www.w3.org/2000/svg','svg')
  for(const [k,v] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))s.setAttribute(k,v)
  const p=document.createElementNS(s.namespaceURI,'path')
  p.setAttribute('d',paths[name]);s.append(p);return s
}
for(const e of document.querySelectorAll('[data-icon]'))e.prepend(icon(e.dataset.icon))

const outcomes={
 empty:['空转写','warn','检测到说话，识别器没有返回文字。'],
 noSound:['音量过低','warn','已采集到音频，但音量很低。检查输入设备或换一段录音。'],
 noSpeech:['未检出语音','warn','服务端收到音频，但分句器没有检测到说话。'],
 noFrames:['没有收音','error','麦克风没有产生音频帧。请检查浏览器权限和输入设备。'],
 noAck:['回执中断','error','音频已发出，接入服务连续 8 秒未确认新帧。已停止收音。'],
 asrStalled:['识别积压','error','接入服务已收音，识别进程连续 8 秒未确认处理新帧。已停止收音。'],
 backlog:['延迟过高','error','队列中有超过 15 秒的音频，已停止收音。'],
 timeout:['等待超时','error','超时仍没有最终结果，已结束本次连接以隔离迟到的结果。'],
 dropped:['连接中断','error','收音或处理期间连接断开，请重新连接。'],
 ignored:['已忽略','good','判为背景对话，保留当前页面。'],
 filler:['已忽略','good','检测到语气词，没有触发操作。'],
 unmatched:['未匹配','warn','已收到文字，没有匹配到可执行的操作。'],
 locked:['暂停中','warn','当前暂停接收指令。说「恢复语音」继续。'],
 quiet:['已暂停','good','暂停接收普通指令。'],
 resumed:['已恢复','good','可以继续说话。'],
 captions:['字幕设置','good','已更新眼镜上的识别提示。'],
 back:['已回退','good','已处理返回操作。'],
 readError:['读取失败','error','已理解操作，但读取会话失败。'],
 guideError:['理解失败','error','指令理解服务超时或不可用。'],
 interrupted:['已打断','warn','新的语音打断了上一轮。'],
 voiceError:['播报失败','error','没有收到完整语音，请查看文字。'],
 answered:['已回答','good','语音回答已返回。'],
 textAnswer:['文字回答','good','当前只显示文字。'],
 voiceControl:['播报设置','good','已处理播报控制。'],
 named:['已匹配','good','通过原始转写匹配到会话。'],
 assisted:['已匹配','good','通过会话名复核匹配到会话。'],
 candidates:['需要选择','warn','有多个候选，等待你选择，未自动打开。'],
 missing:['未找到','warn','没找到对应的会话，没有切换目标。'],
 handled:['已处理','good','已处理操作，结果见眼镜预览。'],
 preview:['等待确认','active','请核对模拟草稿。单独说「发送」，或说「改成…」「取消」。'],
 review:['未发送','warn','需要先看到草稿，再单独说「发送」。'],
 held:['草稿已保留','warn','没有发送。说「恢复草稿」重新核对。'],
 noDraft:['没有草稿','warn','请先直接说要做的任务，或说「问 Codex」加问题。'],
 needTarget:['等待选择','active','请直接说会话名或编号。'],
 memoryPreview:['待确认记忆','active','按提示单独确认，或说取消。'],
 memoryInfo:['记忆设置','good','此连接只使用独立模拟记忆。'],
 memoryQueued:['后台处理中','active','已受理，未核实完成。'],
 memoryDone:['模拟记忆已更新','good','仅在本次测试连接中有效。'],
 memoryError:['记忆服务异常','warn','无法核实结果。'],
 memoryCancelled:['已取消记忆操作','good','没有更改记忆。'],
 memoryFound:['已查询记忆','good','根据匹配结果回答。'],
 memoryMissing:['没有相关记忆','warn','没有匹配结果。'],
 nameNeeded:['等待名称','active','请说会话名，例如「Demo 二」。'],
 created:['模拟已新建','good','新会话已出现在本次测试的列表中。'],
 renamed:['模拟已改名','good','列表名称已更新，原来的消息仍然保留。'],
 checked:['已核对列表','good','已在列表中定位到这个会话。'],
 duplicate:['名称已存在','warn','保留原会话，未重复操作。'],
 changeError:['未能核实','error','请刷新列表核对。'],
 unsupported:['暂不支持','warn','没有执行操作。'],
 clarify:['等待补充','active','需要确认具体操作或会话。'],
 sent:['模拟已发送','good','已把输入添加到当前模拟会话，未调用真实 Codex。'],
 queued:['排队中','active','正在等待当前任务结束。'],
 stopped:['模拟已停止','good','已停止当前模拟任务。'],
 end:['已结束','good','已关闭收音，重新连接可开始新测试。']
}
const sources={voice:'麦克风',sample:'语音样本',upload:'导入音频',button:'快捷操作',text:'文字测试'}
const tests=[
 ['name','打开 mem2','看看 mem two 这个会话','打开 mem2',r=>r.target==='mem2'&&['named','assisted','handled'].includes(r.code)],
 ['back','回退','回退','回到列表',r=>r.code==='back'&&!r.target],
 ['idle','按状态选','看看空闲的第一个会话','打开首个空闲会话 mem2',r=>r.target==='mem2'&&r.code==='handled'],
 ['noise','背景闲聊','我等一下去拿杯水','忽略并留在原处',r=>['ignored','filler'].includes(r.code)&&r.target===r.before],
 ['unknown','未知名称','打开 Zulu 九十九这个会话','不切换到其他会话',r=>['missing','unmatched'].includes(r.code)&&r.target===r.before]
]
const portable=globalThis.labFile
const downloadRequired=!window.isSecureContext&&!portable
const log=[],turns=new Map()
const tape=new Tape(),events=[]
const memoryKey='lingxi.lab.records.2'
let screenText='',lastState='',sharing=false
$('tape').checked=false
$('tape').onchange=()=>{if(!$('tape').checked)tape.clear()}
function snapshot(){
  return {version:2,environment:'rv301-v9-simulated',exported:new Date().toISOString(),turns:log.slice().reverse(),events:[...events]}
}
function save(){
  try{sessionStorage.setItem(memoryKey,JSON.stringify(snapshot()))}catch{}
}
function note(event,code=''){
  events.push({at:Date.now(),event,code,id:connectionId,route:linkName(),sent:frames,received:ack,processed:progress.processed,rtt,page:screenText.split('\n')[0]})
  if(events.length>360)events.shift()
  save()
}
try{
  const previous=JSON.parse(sessionStorage.getItem(memoryKey)||'null')
  if(previous?.version===2){
    log.push(...previous.turns.filter(r=>Object.hasOwn(outcomes,r.code)).slice(-300).reverse())
    events.push(...previous.events.slice(-360))
    $('count').textContent=log.length
  }
}catch{}
const format=ms=>ms==null?'':ms<1000?ms+' ms':(ms/1000).toFixed(2)+' s'
const sourceText=r=>sources[r.source]+(r.sample?' · '+r.sample:'')
function step(i,title,value,status='',time){
  const row=node('div','step '+status),dot=node('i','dot'),text=node('div')
  dot.append(icon(status==='ok'?'check':i))
  text.append(node('strong','',title),node('p','',value))
  row.append(dot,text,node('time','',format(time)))
  return row
}
let current,loading=false,recording=false,job=null,tail=null,muted=false,mode='desk',target='',filter=false
let socket,ready=false,wire,rtt=null,ack=0,frames=0,firstFrame,lastFrame,peak=-96,interval,startTime
let signal=null,progress=new Receipts(),connectionId='',draining=null,micBase=0,micStop=null
function draw(r=current){
  const manual=['button','text'].includes(r?.source)
  const done=!!r?.code,heard=r?.id!=null,final=r?.text!=null
  const [label,tone,hint]=r?.code==='noDraft'&&r.detail?.includes('未重发')?['没有重发','good',r.detail]:
    outcomes[r?.code]||[r||recording?'进行中':'等待输入',r||recording?'active':'','']
  $('resultTag').textContent=label
  $('resultTag').className='tag '+tone
  const skipped=manual?'跳过语音识别':'等待语音'
  const value=r?.text||r?.partial||(done?'没有转写':heard?'识别中…':'等待输入')
  const verb={open:'打开',reply:'查看回复',progress:'查看进度',details:'会话详情',question:'查看提问'}
  const action=verb[r?.detail]||r?.detail||(r?.code==='handled'?r?.screen:label)
  const info=done?(r.screen&&action!==r.screen?action+' · '+r.screen:action):r?.answer?(r.audio!=null?'正在播报 · 可以插话':'正在合成语音…'):r?.chat!=null?'正在生成回答…':final?'正在理解指令…':'等待指令'
  $('steps').replaceChildren(
    step('mic','收音与分句',manual?sourceText(r)+' · '+skipped:heard?sourceText(r)+' · 已检测到说话':r?.code?label:r?.sample?'正在发送样本 · '+r.sample:recording?'正在收音 · 等待说话':skipped,
      heard?'ok':done?'fail':r||recording?'now':'',r?.vad),
    step('text',manual?'输入文字':'原始转写',value,final?'ok':done?'fail':heard?'now':'',r?.asr),
    step('radar',r?.operation?'助手操作':'会话名复核',r?.operation||r?.suggestion||(manual?'文字直接交给指令处理':final?'沿用原始转写':done?'未进入复核':'等待识别结果'),final?'ok':'',r?.planMs),
    step('route','操作结果',info,done?tone==='warn'||tone==='error'?'fail':'ok':final?'now':'',r?.routeMs))
  $('outcome').textContent=hint||(r?.chat!=null?'等待语音服务返回…':final?'已收到完整转写，等待处理。':heard?'正在听，请按正常语速说完。':recording?'请试说「看看 mem2 这个会话」。':'开启收音，或在下方选择一条语音样本。')
  if(r?.answer)$('outcome').textContent=(r.code==='voiceError'?'播报失败 · ':'')+r.answer
  if(r?.audio!=null)$('outcome').textContent+='　首段音频 '+format(r.audio-(r.asr||0))+(muted?' · 已静音':'')
  $('elapsed').textContent='本轮耗时　'+(done?format(r.ms):'—')
  $('elapsed').title='从服务端检出说话或收到文字到给出结果，包含说话时长。'
  $('mark').disabled=!done
  $('mark').replaceChildren(icon('flag'),r?.issue?'已标记':'标记问题')
}
function complete(r,extra){
  if(!r||r.code)return
  Object.assign(r,extra)
  if(r.ms==null)r.ms=Date.now()-r.at
  r.rtt=rtt
  r.fromPage??=screenText
  r.toPage=screenText
  r.transport={id:connectionId,route:linkName(),sent:frames,received:ack,processed:progress.processed}
  if(r.source==='voice')r.micEnd??=micStop??frames
  if(r.id!=null)turns.delete(r.id)
  log.unshift(r)
  if(log.length>300)log.pop()
  note('result',r.code)
  $('count').textContent=log.length
  if(current===r)draw()
  if(!$('history').hidden)historyRows()
  sync()
}
function trace(e){
  let r=turns.get(e.id)
  if(e.phase==='speech'){
    const fileInput=['sample','upload'].includes(e.source)
    r=fileInput&&job?.row&&!job.row.id?job.row:{at:Date.now(),source:e.source,before:target}
    if(fileInput&&job?.row)r.vad=Date.now()-r.at
    r.id=e.id
    r.fromPage=screenText
    turns.set(e.id,r)
    current=r
    if(e.source==='voice'){
      // Use the energy onset with a short lead-in. During playback the energy
      // meter is gated, so keep a second before the recognizer's receipt.
      r.micStart=Math.max(micBase+1,(signal?.from!=null?signal.from-5:progress.covered()-25)+1)
      if(signal)r.vad=Math.max(0,Date.now()-signal.start)
      signal=null
      interval=Date.now()
    }
  }
  if(!r)return
  if(e.phase==='partial')r.partial=e.text
  if(e.phase==='transcript')Object.assign(r,{asr:e.ms,text:e.text,suggestion:e.suggestion})
  if(e.phase==='transcript'&&r.source==='voice')r.micEnd=micStop??frames
  if(e.phase==='operation')Object.assign(r,{operation:e.operation,tool:e.tool,planMs:Math.max(0,e.ms-r.asr)})
  if(e.phase==='chat')Object.assign(r,{chat:e.ms,routeMs:e.routeMs,question:e.question})
  if(e.phase==='answer')Object.assign(r,{answer:e.answer,answerMs:e.ms})
  if(e.phase==='audio')r.audio=e.ms
  if(e.phase==='result'){
    if(e.mode){target=e.target;mode=e.mode;setMode()}
    if(!['button','text'].includes(r.source))r.peak=peak
    complete(r,e)
    if(recording&&r.source==='voice'){interval=Date.now();peak=-96;firstFrame=frames;signal=null}
  }else if(current===r)draw()
  sync()
}

const render=mount($('glass'),t=>command(t,true))
function setMode(){
  $('chatMode').classList.toggle('active',mode==='chat')
  $('deskMode').classList.toggle('active',mode!=='chat')
}
function banner(message,retry=false){
  $('banner').hidden=!message
  $('banner').firstElementChild.textContent=message||''
  $('retry').hidden=!retry
}
function sync(){
  const busy=!ready||!!job||loading||!!tail
  $('mic').disabled=busy&&!recording
  $('mic').classList.toggle('on',recording)
  $('mic').replaceChildren(icon(recording?'stop':'mic'),recording?'结束收音':loading?'申请权限…':downloadRequired?'麦克风版':'开始收音')
  $('download').disabled=!ready
  $('https').disabled=!ready
  $('cancel').hidden=!job
  $('run').disabled=busy||recording
  $('upload').disabled=busy||recording
  $('reset').disabled=!!job
  $('run').replaceChildren(icon('play'),job?.batch?'回归中…':'一键回归')
  for(const b of document.querySelectorAll('#samples button'))b.disabled=busy||recording
  for(const b of document.querySelectorAll('[data-cmd],.gRow,#submit'))b.disabled=busy
  $('tip').textContent=job?.title||(recording?'可连续说话。结束收音后可测试固定样本。':'语音样本经过真实识别，文字测试跳过收音和转写。')
}
function raw(body){
  if(!ready||socket?.readyState!==1)return false
  if(socket.bufferedAmount>128000){shutdown('网络拥堵，音频未能及时送达。');return false}
  socket.send(wire.wrap(body))
  return true
}
function send(data){return raw(new TextEncoder().encode(JSON.stringify(data)))}
function command(text,button=false){
  if(!text.trim()||job||!ready||loading||tail)return
  banner()
  audio.enable().catch(()=>banner('浏览器禁止播报。请点一下扬声器。'))
  if(send({type:'text',text,button}))$('entry').value=''
}
$('form').onsubmit=e=>{e.preventDefault();command($('entry').value)}
for(const b of document.querySelectorAll('[data-cmd]'))b.onclick=()=>command(b.dataset.cmd,true)
const errors={busy:'测试连接已满，请稍后重试。',asr:'语音服务连接中断。',end:'已按指令结束收音。',rate:'请求过快，请重新测试。',service:'会话处理出错。',denied:'测试链接失效，请使用最新的完整链接。',timeout:'连接超时。'}
let heartbeat,expiry,lastAnswer,invite='',endpoint=null,child,directPort,releasePort
const campus=globalThis.lingxiOrigin||location.origin
const defaultIntro=$('localText').textContent
function updateEndpoint(value){
  if(!downloadRequired||location.origin!==campus)return
  endpoint=value
  $('https').hidden=!value
  $('localText').textContent=value?'点「浏览器收音」，在新页点 Enter site。请保持本页打开，语音将通过本页直连。电脑也可下载后用 Chrome 或 Edge 打开，文件请勿转发。':defaultIntro
}
$('https').onclick=()=>{
  if(!endpoint||!ready)return
  if(Date.now()>endpoint.until-30000)return banner('临时入口正在换址，请稍后重试。')
  // The provider consent page does not receive the lab credential in its URL.
  child=window.open(endpoint.origin+'/','_blank')
  if(!child)banner('请允许当前页面打开新窗口，再试一次。')
}
window.addEventListener('message',e=>{
  if(downloadRequired&&e.source===child&&child&&e.origin===endpoint?.origin&&e.data==='lingxi-ready'&&ready){
    releasePort?.()
    const {port1,port2}=new MessageChannel()
    releasePort=servePort(port1)
    child.postMessage({type:'lingxi-invite',invite},e.origin,[port2])
    child=null
  }
  if(window.opener&&e.source===window.opener&&e.origin===campus&&e.data?.type==='lingxi-invite'&&!ready){
    invite=e.data.invite
    directPort=e.ports[0]
    window.opener=null
    connect()
  }
})
function shutdown(reason,code='dropped'){
  clearTimeout(expiry);clearInterval(heartbeat)
  if(ready)note('closed',reason||'reset')
  if(recording&&!turns.size&&reason){
    const r=current={source:'voice',at:signal?.start??interval,peak}
    complete(r,{code})
  }
  if(job?.batch&&!$('report').hidden)$('report').querySelector('.reportHead').textContent='语音回归已中止'
  if(ready||loading||recording||job){
    ready=false
    stopMic(false)
    audio.clearAudio()
    for(const r of turns.values())complete(r,{code})
    if(job?.row&&!job.row.code)complete(job.row,{code})
    job=null
  }
  if(socket){
    const old=socket
    socket=null;old.onclose=old.onmessage=null;old.close()
  }
  wire?.clear();wire=null
  ready=false;target='';mode='desk';setMode()
  $('transport').textContent='等待连接'
  $('connect').className='status bad';$('connect').textContent='未连接'
  if(reason)banner(reason,true)
  sync()
}
function receive(p){
  if(p.type==='ready'){
    connectionId=p.id||''
    clearTimeout(expiry)
    ready=true;banner()
    note('connected')
    $('connect').className='status ok';$('connect').textContent='服务在线'
    $('transport').textContent='已连接'
    sync()
    lastAnswer=Date.now()
    const ping=()=>{
      if(Date.now()-lastAnswer>18000)return shutdown('语音服务没有响应，收音已关闭。')
      send({type:'ping',at:Date.now()})
    }
    ping();heartbeat=setInterval(ping,4000)
  }
  if(p.type==='view'){
    render(p.view)
    const v=p.view
    const pageBody=v.listMode?v.entries.map(e=>[e.num,e.name,e.sub,e.state,e.when].filter(Boolean).join('  ')).join('\n'):
      $('glass').querySelector('.gBody').innerText
    screenText=[v.title,[v.badge,v.clock].filter(Boolean).join('  '),pageBody,v.field||v.action,v.assist].filter(Boolean).join('\n').slice(0,1200)
    sync()
  }
  if(p.type==='trace')trace(p.event)
  if(p.type==='audio.delta'&&!muted&&!document.hidden&&!preview){
    if(!audio.output(p.audio))banner('已收到语音，但浏览器暂停了播放。请点一下扬声器。')
  }
  if(p.type==='playback.clear')audio.clearAudio()
  if(p.type==='exit')return shutdown(errors[p.code]||'连接已关闭，请重新连接。',p.code==='end'?'end':'dropped')
  if(p.type==='busy')banner('正在处理语音，请等本句话说完再输入。')
  if(p.type==='pong'){
    lastAnswer=Date.now();rtt=Math.max(0,lastAnswer-p.at)
    updateEndpoint(p.public)
  }
  if(p.type==='pong'||p.type==='ack'){
    progress.update(p,Date.now())
    ack=progress.received
    networkStatus()
  }
}
function networkStatus(){
  const stage=progress.state(Date.now())
  if(stage!==lastState){lastState=stage;note('transport',stage)}
  const slow=stage!=='ok'
  $('transport').classList.toggle('bad',slow)
  $('transport').textContent=linkName()+(rtt==null?'':' '+rtt+' ms')+
    (slow?' · '+(frames-ack)+' 帧待接收 · '+(ack-progress.covered())+' 帧待识别':
      frames?' · 已收 '+ack+' 帧'+(progress.processed==null?'':' · 识别端 '+progress.processed):'')
  $('connect').className='status '+(slow?'bad':'ok')
  $('connect').textContent=stage==='recognizing'?'识别延迟':slow?'传输延迟':'服务在线'
  return stage
}
function makeSocket(path){
  if(directPort)return new LinkedSocket(directPort,path)
  return new WebSocket(portable?portable.endpoint.replace(/\/voice$/,path):(location.protocol==='https:'?'wss://':'ws://')+location.host+path)
}
function linkName(){
  return directPort?'内网转发':location.protocol==='https:'?'公网隧道':'内网直连'
}
function connect(){
  shutdown()
  frames=ack=0;rtt=null;current=null;progress=new Receipts();connectionId='';draw()
  render({title:'灵犀',line1:'正在连接测试服务…'})
  $('connect').className='status';$('connect').textContent='连接中'
  banner()
  let creds
  try{
    const key=portable?.invite||location.hash.slice(1)||invite||sessionStorage.getItem('lab')||''
    if(!/^[a-zA-Z0-9_-]{86}$/.test(key))throw Error()
    creds=Uint8Array.from(atob(key.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
    if(creds.length!==64)throw Error()
    invite=key
    if(!portable)try{sessionStorage.setItem('lab',key);history.replaceState(null,'',location.pathname)}catch{}
  }catch{
    render({title:'灵犀',line1:'请使用完整的测试链接'})
    return shutdown('缺少测试凭证，请重新打开带有 # 的完整链接。')
  }
  const s=socket=makeSocket('/voice')
  s.binaryType='arraybuffer'
  expiry=setTimeout(()=>{
    if(directPort){
      directPort.close();directPort=null
      return connect()
    }
    shutdown('服务连接超时。请检查网络后重试。')
  },directPort?4500:12000)
  s.onclose=()=>{
    if(s!==socket)return
    if(directPort){directPort.close();directPort=null}
    shutdown('连接已断开，麦克风已关闭。')
  }
  s.onmessage=({data})=>{
    if(s!==socket)return
    try{
      const bytes=new Uint8Array(data)
      if(!wire){
        const pair=initiate(bytes,creds.subarray(0,32),creds.subarray(32),n=>crypto.getRandomValues(new Uint8Array(n)))
        wire=pair.wire;s.send(pair.hello)
        return
      }
      receive(JSON.parse(new TextDecoder().decode(wire.open(bytes))))
    }catch(err){
      console.error(err.name)
      shutdown('未能读取服务消息，请确认使用最新的完整链接。')
    }
  }
}
$('retry').onclick=connect
$('reset').onclick=()=>{$('report').hidden=true;connect()}
$('mute').onclick=()=>{
  muted=!muted
  audio.clearAudio()
  if(!muted)audio.enable().catch(()=>banner('浏览器禁止播放。'))
  $('mute').replaceChildren(icon(muted?'mute':'speaker'))
  $('mute').title=muted?'开启播报':'关闭播报'
  $('mute').setAttribute('aria-label',$('mute').title)
}
const levels=new Array(85).fill(0)
function wave(){
  const c=$('wave'),scale=devicePixelRatio||1
  c.width=Math.round(c.clientWidth*scale);c.height=Math.round(c.clientHeight*scale)
  const g=c.getContext('2d')
  g.scale(scale,scale)
  const n=Math.floor(c.clientWidth/4)
  for(let i=0;i<n;i++){
    const h=3+(levels[levels.length-n+i]||0)*22
    g.fillStyle=h>3?'#5469e9':'#cdd6eb'
    g.fillRect(i*4,(27-h)/2,2,h)
  }
}
new ResizeObserver(wave).observe($('wave'))
const pad=n=>String(n).padStart(2,'0')
function frame(samples,source=0,quiet=false){
  const body=new Uint8Array(1282)
  body[1]=source
  body.set(new Uint8Array(samples.buffer,samples.byteOffset,1280),2)
  if(!raw(body))return
  frames=progress.append(Date.now())
  if(quiet)return
  if(!source&&recording&&$('tape').checked)tape.put(samples,connectionId,frames)
  let sum=0
  for(const v of samples)sum+=v*v
  const db=Math.max(-96,Math.round(10*Math.log10(sum/640/32768**2)))
  lastFrame=Date.now()
  peak=Math.max(peak,db)
  // This meter is diagnostic only. It never starts a turn or submits a command.
  if(recording&&!turns.size&&db>=-50){
    if(!signal)signal={start:lastFrame,from:frames-1}
    signal.last=lastFrame;signal.end=frames
  }
  levels.push(Math.max(0,Math.min(1,(db+60)/48)));levels.shift()
  wave()
  $('meter').textContent=db+' dBFS'
  const sec=Math.floor((lastFrame-startTime)/1000)
  $('duration').textContent=pad(Math.floor(sec/60))+':'+pad(sec%60)
}
function resetMeter(){
  levels.fill(0);wave()
  $('duration').textContent='00:00';$('meter').textContent='麦克风未开启'
}
const zero=new Int16Array(640)
function stopMic(flush){
  if(recording)micStop=frames
  if(recording)note('micOff',document.hidden?'background':flush?'stop':'interrupted')
  const drain=ready&&recording&&flush
  recording=loading=false
  clearInterval(tail);tail=null;draining=null
  audio.silence(drain)
  if(drain){
    const collected=frames
    let ticks=0
    tail=setInterval(()=>{
      frame(zero,0,true)
      if(++ticks>=35){
        clearInterval(tail);tail=null
        if(ready&&!turns.size&&(!current||signal))draining=collected
        sync()
      }
    },40)
  }
  resetMeter();sync()
  if(!current?.code)draw()
}
function detection(from){
  if(frames<=from)return 'noFrames'
  if(ack<=from)return 'noAck'
  if(progress.covered()<=from)return 'asrStalled'
  return peak<-55?'noSound':'noSpeech'
}
function localResult(collected=frames){
  const from=signal?.from??firstFrame
  const code=collected<=from?'noFrames':detection(from)
  const r=current={source:'voice',at:signal?.start??interval,peak,frames:collected-from,
    micStart:Math.max(firstFrame+1,from-4),micEnd:collected}
  signal=null;interval=Date.now();peak=-96;firstFrame=frames
  complete(r,{code})
}
function startMeter(){
  startTime=lastFrame=interval=Date.now();peak=-96;firstFrame=frames;signal=null;draining=null
}
$('local').hidden=!downloadRequired
$('download').onclick=async()=>{
  if(!invite||!ready)return
  try{
    const response=await fetch('/desktop.html')
    if(!response.ok)throw Error()
    const html=(await response.text()).replace('__LOCAL_INVITE__',invite)
    const link=node('a')
    link.download='Lingxi-Voice.html'
    link.href=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}))
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),5000)
    banner('请用电脑浏览器打开下载的 Lingxi-Voice.html，然后点「开始收音」。')
  }catch{banner('下载失败，请重试。')}
}
$('mic').onclick=async()=>{
  if(downloadRequired)return $('download').click()
  if(recording||loading)return stopMic(true)
  loading=true;sync();banner()
  try{
    await audio.listen(x=>frame(x),()=>{stopMic(false);banner('麦克风已断开，请重新开始收音。')})
    if(!ready||!loading)return
    loading=false;recording=true;micBase=frames;micStop=null
    note('micOn')
    current=null;startMeter();sync();draw()
  }catch(e){
    stopMic(false)
    banner(e.name==='NotAllowedError'?'浏览器未允许麦克风。请在地址栏的网站设置中允许麦克风。':e.name==='NotFoundError'?'未发现麦克风，请连接输入设备。':e.name==='Error'?e.message:'麦克风启动失败，请检查设备占用和权限。')
  }
}
setInterval(()=>{
  if(!ready||document.hidden)return
  const now=Date.now()
  const stage=networkStatus()
  if(['noAck','asrStalled','backlog'].includes(stage))return shutdown(outcomes[stage][2],stage)
  if(draining!=null&&progress.covered()>=draining+15){
    if(!turns.size&&(!current||signal))localResult(draining)
    draining=null
  }
  if(recording){
    if(now-lastFrame>3500){
      const row=current={source:'voice',at:lastFrame}
      complete(row,{code:'noFrames'})
      stopMic(false);banner('麦克风停止提供音频，请重新开始收音。')
    }else if(!turns.size&&progress.settled(signal,now)){
      localResult()
    }else if(!turns.size&&!signal&&now-interval>5000&&progress.covered()>firstFrame){
      if(!current)localResult()
      else{interval=now;peak=-96;firstFrame=frames}
    }
  }
  for(const r of turns.values()){
    if(now-r.at>(r.chat!=null?45000:35000))return shutdown(outcomes.timeout[2],'timeout')
  }
},400)
setInterval(()=>{if(recording||job)note('sample')},5000)
window.addEventListener('pagehide',()=>shutdown())
window.addEventListener('pageshow',e=>{if(e.persisted)connect()})
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden)return
  audio.clearAudio()
  if(job)return shutdown('离开页面，已停止样本测试。')
  if(recording||loading){stopMic(true);banner('页面进入后台，已关闭麦克风。')}
})

const wait=n=>new Promise(resolve=>setTimeout(resolve,n))
async function sample(owner,test,file){
  const [id,label,phrase]=test
  owner.title='准备音频 · '+phrase
  const b=$('sample-'+id)
  b?.classList.add('playing')
  sync()
  try{
    const data=file?await file.arrayBuffer():portable?Uint8Array.from(atob(portable.samples[id]),c=>c.charCodeAt(0)).buffer:
      await (await fetch('/audio/'+id+'.wav',{signal:AbortSignal.timeout(10000)})).arrayBuffer()
    if(owner!==job)return
    const pcm=await audio.decode(data)
    if(owner!==job)return
    owner.title='识别中 · '+phrase;sync()
    startMeter()
    const row=current=owner.row={source:file?'upload':'sample',at:Date.now(),sample:label,original:file?undefined:phrase,before:target}
    draw()
    let at=performance.now(),i=0
    while(job===owner&&!row.code&&i<pcm.length+150){
      const quiet=i>=pcm.length
      frame(pcm[i++]||zero,file?2:1,quiet)
      at=Math.max(at+40,performance.now())
      await wait(Math.max(0,at-performance.now()))
      if(quiet&&i>pcm.length+45&&!row.id&&progress.covered()>=firstFrame+pcm.length+15)break
    }
    if(job!==owner)return
    row.peak=peak
    if(!row.id){
      while(owner===job&&!row.id&&progress.covered()<firstFrame+pcm.length+15)await wait(80)
      if(owner!==job)return
    }
    if(!row.id){
      complete(row,{code:detection(firstFrame)})
      if(row.code==='noAck')shutdown('音频没有收到回执，请检查网络。')
    }else{
      const deadline=Date.now()+18000
      while(job===owner&&!row.code&&Date.now()<deadline)await wait(80)
      if(!row.code&&job===owner)shutdown(outcomes.timeout[2],'timeout')
    }
    return row
  }finally{
    b?.classList.remove('playing')
    if(job===owner)resetMeter()
  }
}
function report(rows,progress){
  const panel=$('report')
  panel.hidden=false
  panel.replaceChildren(node('div','reportHead','语音回归　'+rows.filter(r=>r.passed).length+' / '+tests.length+' 通过　'+progress))
  for(const r of rows){
    const line=node('div','case'),desc=node('div')
    desc.append(node('strong','',r.original),node('p','','期望 '+r.expected+'　·　识别为 '+(r.text||'无文字')+'　·　'+outcomes[r.code][0]+(r.target?'　当前 '+r.target:'')))
    line.append(desc,node('span','tag '+(r.passed?'good':'error'),r.passed?'通过':'待检查'))
    panel.append(line)
  }
}
async function run(test,file){
  if(job||recording||!ready||tail||loading)return
  if(file&&file.size>10*1024*1024)return banner('请导入 10 MB 以内的单句音频。')
  const batch=!test
  banner()
  audio.enable().catch(()=>{})
  if(batch||turns.size)connect()
  const owner=job={batch,title:'准备测试…'}
  const results=[]
  sync()
  try{
    while(job===owner&&!ready)await wait(50)
    for(const t of batch?tests:[test]){
      if(owner!==job)break
      const prefix=(results.length+1)+' / '+tests.length
      if(batch)report(results,'正在测试 '+prefix+' · '+t[1])
      const r=await sample(owner,t,file)
      if(owner!==job||!r)return
      if(batch){
        r.expected=t[3];r.passed=t[4](r)
        save()
        results.push(r)
        if(!$('history').hidden)historyRows()
      }
      owner.row=null
      await wait(240)
    }
    if(batch&&job===owner){
      report(results,'已完成')
      $('report').scrollIntoView({behavior:'smooth',block:'nearest'})
    }
  }catch(e){
    if(job===owner){
      banner(e.message.includes('单句')?e.message:'无法读取音频，请使用 WAV 或 MP3，检查网络后重试。')
      if(batch)report(results,'未完成')
    }
  }finally{
    if(job===owner){job=null;sync()}
  }
}
for(const t of tests){
  const b=node('button','',t[1]);b.prepend(icon('play'));b.title=t[2];b.id='sample-'+t[0]
  b.onclick=()=>run(t);$('samples').append(b)
}
$('run').onclick=()=>run()
$('cancel').onclick=()=>{$('report').hidden=true;connect()}
$('upload').onclick=()=>$('file').click()
$('file').onchange=e=>{
  const f=e.target.files[0]
  if(f)run(['file','导入录音','自选音频'],f)
  e.target.value=''
}
function dialog(title,children,ok='知道了',save){
  $('modalTitle').textContent=title
  $('content').replaceChildren(...children)
  $('ok').textContent=ok
  $('dialogForm').onsubmit=()=>save?.()
  $('modal').showModal()
}
$('dismiss').onclick=()=>$('modal').close()
$('help').onclick=()=>dialog('怎么测试',[
  '先跑「一键回归」。五段固定录音会依次送入语音服务。每次回归从新的模拟会话列表开始。',
  '点「开始收音」后正常说话。试试「看看 mem2 这个会话」「回退」「看看空闲的第一个会话」。选择聊天可以测试语音播报和打断。',
  '会话页可以直接问「有几个会话正在运行」「这轮结果怎么样」。播报时可以直接插话，说「停一下」停止播报，或说「只显示文字」。',
  '直接说「再跑一遍对照实验」会生成草稿，单独说「发送」才提交。说「问 Codex」加上问题也可起草。已由灵犀回答的问题，说「问 Codex」可以沿用原话。',
  '文字框跳过语音识别。「导入音频」会按正常语速发送 30 秒以内的单句录音。按钮和文字沿用同一套指令处理规则。',
  '结果不符合预期时，点「标记问题」。本标签页暂存最近 300 轮。导出的 JSON 包含转写、页面和备注，请留意隐私。',
  '会话和操作均为模拟。录音送往自托管服务识别。只有先勾选保留录音、再同步并选择附带录音，才会保存到诊断服务器。'
].map(t=>node('p','',t)))
function mark(r){
  if(!r?.code)return
  const category=node('select'),note=node('textarea')
  for(const x of ['没有反应','语音没识别','转写错误','选错会话','误触发','页面显示','语音播报','延迟过高','其他'])category.add(new Option(x,x))
  category.setAttribute('aria-label','问题类型');note.setAttribute('aria-label','预期和备注')
  category.value=r.issue?.category||'没有反应'
  note.rows=4;note.placeholder='我实际说了什么？原本希望发生什么？';note.maxLength=1000;note.value=r.issue?.note||''
  dialog('标记问题',[node('p','',r.text||outcomes[r.code][2]),category,note],'保存标记',()=>{
    r.issue={category:category.value,note:note.value}
    save()
    historyRows()
    if(r===current)$('mark').replaceChildren(icon('flag'),'已标记')
  })
}
$('mark').onclick=()=>mark(current)
let preview
function stopPreview(){
  if(!preview)return
  preview.src?.stop()
  preview.button.textContent=preview.label
  preview=null
}
async function playClip(clip,button){
  const playing=preview?.button===button
  stopPreview()
  if(playing)return
  const own=preview={button,label:button.textContent}
  try{
    const ctx=await audio.enable()
    if(preview!==own||document.hidden)return
    audio.clearAudio()
    const data=ctx.createBuffer(1,(clip.endMs-clip.startMs)*16,16000)
    const pcm=data.getChannelData(0)
    let n=0
    for(let i=clip.startMs/40;i<clip.endMs/40;i++){
      for(const v of tape.frames[i])pcm[n++]=v/32768
    }
    const src=own.src=ctx.createBufferSource()
    src.buffer=data
    src.connect(ctx.destination)
    src.onended=()=>{if(preview===own){button.textContent=own.label;preview=null}}
    src.start()
    button.textContent='停止回放'
  }catch{if(preview===own){preview=null;button.textContent='重试回放'}}
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopPreview()})
function showLog(visible){
  stopPreview()
  if(visible){
    if(recording||loading)stopMic(true)
    historyRows()
  }
  $('live').hidden=visible;$('history').hidden=!visible
  $('home').classList.toggle('active',!visible);$('logs').classList.toggle('active',visible)
}
$('home').onclick=()=>showLog(false)
$('logs').onclick=()=>showLog(true)
function historyRows(){
  stopPreview()
  $('rows').replaceChildren()
  $('stats').textContent=log.length+' 轮 · '+log.filter(r=>r.issue).length+' 已标记'
  $('clear').disabled=$('export').disabled=!log.length
  $('clear').disabled=!log.length&&!events.length&&!tape.frames.length
  $('share').disabled=sharing||!invite||(!log.length&&!events.length&&!tape.frames.length)
  $('uploadLog').disabled=sharing||!invite
  $('issues').classList.toggle('active',filter)
  $('all').classList.toggle('active',!filter)
  for(const r of log){
    if(filter&&!r.issue)continue
    const [label,tone,desc]=outcomes[r.code]
    const line=node('div','record'),body=node('div'),actions=node('div','logactions')
    body.append(node('span','tag '+tone,label),node('small','',new Date(r.at).toLocaleTimeString()+' · '+sourceText(r)+' · '+format(r.ms)),node('h3','',r.text||'无最终转写'))
    if(r.suggestion)body.append(node('p','','复核　'+r.suggestion))
    if(r.operation)body.append(node('p','','助手操作　'+r.operation+' · '+format(r.planMs)))
    if(r.answer)body.append(node('p','','灵犀　'+r.answer))
    body.append(node('p','',[desc,r.detail,r.screen].filter(Boolean).join('　')))
    if(r.transport){
      const p=r.transport
      body.append(node('p','',[p.route,format(r.rtt),'发出 '+p.sent+' 帧','网关 '+p.received,p.processed==null?'':'识别端 '+p.processed].filter(Boolean).join(' · ')))
    }
    const clip=tape.clip(r)
    if(clip){
      const b=node('button','playClip',clip.partial?'回放保留片段':'回放原音')
      b.onclick=()=>playClip(clip,b)
      body.append(b)
    }
    if(r.toPage||r.fromPage){
      const d=node('details')
      d.append(node('summary','','对照操作前后页面'))
      const pages=node('div','pagePair')
      for(const [title,text] of [['操作前',r.fromPage],['处理后',r.toPage]]){
        if(!text)continue
        const pane=node('div','')
        pane.append(node('strong','',title),node('p','',text))
        pages.append(pane)
      }
      d.append(pages)
      body.append(d)
    }
    if(r.expected)body.append(node('p',r.passed?'':'bad',(r.passed?'通过':'待检查')+' · 预期 '+r.expected))
    if(r.issue)body.append(node('p','bad',r.issue.category+'　'+r.issue.note))
    function add(title,fn){
      const b=node('button','',title)
      b.onclick=fn;actions.append(b)
    }
    const test=tests.find(t=>t[1]===r.sample)
    if(test)add('重测样本',()=>{showLog(false);run(test)})
    if(r.text)add('带入文字',()=>{showLog(false);$('entry').value=r.text;$('entry').focus()})
    add(r.issue?'修改标记':'标记问题',()=>mark(r))
    line.append(body,actions);$('rows').append(line)
  }
  if(!$('rows').children.length)$('rows').append(node('p','empty',filter?'还没有标记问题。':'每一轮测试结束后，结果将显示在这里。'))
}
$('all').onclick=()=>{filter=false;historyRows()}
$('issues').onclick=()=>{filter=true;historyRows()}
$('clear').onclick=()=>dialog('清空测试记录',[node('p','','清空后无法恢复，是否继续？')],'清空记录',()=>{
  log.length=0;$('count').textContent=0;historyRows();$('report').hidden=true
  events.length=0;tape.clear();$('tape').checked=false;save();historyRows()
  if(current?.code){current=null;draw()}
})
$('export').onclick=()=>{
  const data=snapshot()
  const link=node('a')
  link.download='lingxi-'+Date.now()+'.json'
  link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
  link.click();setTimeout(()=>URL.revokeObjectURL(link.href),5000)
}
function requestSync(data,local){
  const seconds=local?tape.frames.length/25:0
  const attach=node('input');attach.type='checkbox'
  const choice=node('label','recordopt')
  choice.append(attach,'附带最近 '+seconds.toFixed(1)+' 秒录音')
  const info=node('p','','将 '+data.turns.length+' 轮测试的转写、模拟页面、备注和连接数据发到自托管诊断服务。保存 24 小时。')
  dialog('同步诊断',seconds?[info,choice]:[info],'确认同步',async()=>{
    const pcm=attach.checked?tape.bytes():new Uint8Array(0)
    if(pcm.length)data={...data,turns:data.turns.map(r=>({...r,clip:tape.clip(r)}))}
    sharing=true;historyRows()
    const show=s=>$('shareNote').textContent=s
    show('正在连接诊断服务…')
    try{
      const id=await sendReport(makeSocket('/report'),initiate,invite,data,pcm,n=>show('正在同步 '+n+'%'))
      show('已同步 '+data.turns.length+' 轮 · 诊断编号 '+id+' · '+(pcm.length?'已附录音':'未附录音'))
    }catch{show('同步未完成，记录仍在本页。请重试或导出 JSON。')}
    finally{pcm.fill(0);sharing=false;historyRows()}
  })
}
$('share').onclick=()=>requestSync(snapshot(),true)
$('uploadLog').onclick=()=>$('logFile').click()
$('logFile').onchange=async e=>{
  const f=e.target.files[0]
  e.target.value=''
  if(!f)return
  try{
    if(f.size>4000000)throw Error()
    const data=JSON.parse(await f.text())
    if(data.environment!=='rv301-v9-simulated'||![1,2].includes(data.version)||!Array.isArray(data.turns)||data.turns.length>300)throw Error()
    requestSync(data,false)
  }catch{$('shareNote').textContent='请选择由灵犀语音测试台导出的 JSON。'}
}
draw()
if(window.opener&&location.protocol==='https:'&&!location.hash){
  sync()
  window.opener.postMessage('lingxi-ready',campus)
  setTimeout(()=>{if(!invite&&!socket)connect()},6500)
}else connect()
