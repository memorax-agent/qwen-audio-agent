import { decode } from './decode.js'

export const home = {
  badge: '待机', title: '灵犀语音', line1: 'Rax Link  ·  自托管',
  line2: '轻触后传音  ·  最长 90 秒', action: '轻触镜腿开始'
}

function short(s) {
  const clean = (s || '').replace(/\s+/g,' ').trim()
  return clean.length <= 15 ? clean : clean.slice(0,14) + '…'
}

export function wav(pcm) {
  const packet = new ArrayBuffer(44 + pcm.byteLength)
  const view = new DataView(packet)
  view.setUint32(0,0x52494646)
  view.setUint32(4,36 + pcm.byteLength,true)
  view.setUint32(8,0x57415645)
  view.setUint32(12,0x666d7420)
  view.setUint32(16,16,true)
  view.setUint16(20,1,true)
  view.setUint16(22,1,true)
  view.setUint32(24,24000,true)
  view.setUint32(28,48000,true)
  view.setUint16(32,2,true)
  view.setUint16(34,16,true)
  view.setUint32(36,0x64617461)
  view.setUint32(40,pcm.byteLength,true)
  new Uint8Array(packet,44).set(pcm)
  return packet
}

// Cancel both the audible buffer and any queued audio on a new speech event.
export function audioQueue(make, status, error) {
  let queue = [], current = null, watchdog
  function clear() {
    queue = []
    const p = current
    current = null
    if (watchdog != null) clearTimeout(watchdog)
    if (p) {
      try { p.stop() } catch (_) {}
      try { p.destroy() } catch (_) {}
    }
  }
  function next() {
    if (current || !queue.length) return
    try {
      const p = make()
      current = p
      const pcm = queue.shift()
      const fail = () => { if (current === p) error('P2','扬声器播放失败') }
      p.onError(fail)
      p.onPlay(() => { if (p === current) status(true) })
      p.onEnded(() => {
        if (p !== current) return
        if (watchdog != null) clearTimeout(watchdog)
        current = null
        try { p.destroy() } catch (_) {}
        if (!queue.length) status(false)
        else next()
      })
      p.onCanplay(() => {
        if (current !== p) return
        try { p.play() } catch (_) { fail() }
      })
      watchdog = setTimeout(fail,6000)
      p.setBuffer(wav(pcm),'wav')
    } catch (_) { error('P1','请切到全屏重试') }
  }
  return {
    clear,
    push(pcm) {
      if (queue.length >= 45) return error('P3','待播语音过长')
      queue.push(pcm)
      next()
    },
    pending() { return !!current || !!queue.length }
  }
}

// Hosts may ignore the requested sample rate. Keep the fractional sample
// position across callbacks, including on 44.1 kHz and 24 kHz hosts.
export function capture16() {
  let first=null, samples=0, rate=0, phase=0, sum=0
  const rates=[16000,22050,24000,32000,44100,48000]
  return function convert(buffer,time){
    const input=new Int16Array(buffer)
    if(!rate){
      if(first===null){first=time;return null}
      samples+=input.length
      if(time-first<850)return null
      const hz=samples*1000/(time-first)
      rate=rates.reduce((best,h)=>Math.abs(h-hz)<Math.abs(best-hz)?h:best)
    }
    if(rate===16000)return new Uint8Array(buffer)
    const out=new Int16Array(Math.floor((phase+input.length*16000)/rate))
    let k=0
    for(let i=0;i<input.length;i++){
      const used=Math.min(rate-phase,16000)
      sum+=input[i]*used
      phase+=used
      if(phase===rate){
        out[k++]=Math.round(sum/rate)
        phase=16000-used
        sum=phase*input[i]
      }
    }
    return new Uint8Array(out.buffer)
  }
}

// Keep a new page from starting a recorder until the old stop has settled.
let recorderBusy = false
function stopRecording(mic, starting) {
  function stop() {
    try {
      return Promise.resolve(mic.stop()).then(() => true, () => false)
    } catch (_) { return Promise.resolve(false) }
  }
  const first = stop()
  // Permission may still be pending. A stop before start resolves can be a no-op.
  if (starting) return Promise.all([first, starting.catch(() => {})]).then(stop)
  return first.then(ok => ok || stop())
}

export function session(show, connect, hooks = {}) {
  const convert = capture16()
  const continuous=!!hooks.continuous
  let hearingUntil=0
  let panel=null
  let active = true, ready = false, mic, socket, ticker, starting
  let start = Date.now(), lastFrame = 0, lastServer = 0, sent = 0
  let turns = 0, played = 0, cuts = 0, cutPending = false
  let title = '连接中', line1 = '正在连接测试服务', line2 = '麦克风尚未开启'
  const stats = () => '收音 ' + turns + ' 轮   播放 ' + played + ' 段   打断 ' + cuts
  function redraw() {
    if (!active) return
    const left = Math.max(0,90 - Math.floor((Date.now()-start)/1000))
    if (panel && sent) {
      const {nonce:_nonce,tap:_tap,...view}=panel
      return show({...view,seconds:continuous?(hearingUntil?'听到了':'在听'):left+'s'},false)
    }
    if(continuous)return show({title,line1,line2,badge:ready?'准备中':'连接',action:'无需按住 · 就绪后直接说话'},false)
    show({ title, line1, line2, badge: ready ? left+' s' : '连接', action:'轻触结束对话' }, false)
  }
  function close(code, summary, hidden) {
    if (!active) return
    active = false
    if (ticker != null) clearInterval(ticker)
    player.clear()
    const stopping = mic && stopRecording(mic, starting)
    if (socket) { try { socket.close() } catch (_) {} }
    parts=[]
    function finish(ok) {
      if (hidden) return
      if (!ok || code==='M7') {
        show({badge:'M7', title:'未确认停录', line1:'请退出语音页面',
          line2:'若一直未恢复，请重启眼镜', action:'请先暂停测试'}, true)
        return
      }
      if(continuous)return show({badge:code==='结束'?'待机':code,title:code==='结束'?'已停止聆听':summary,
        line1:mic?'麦克风已关闭':'麦克风未开启',line2:'轻触一次就能继续',action:'轻触开始'},true)
      show({badge:code, title:summary, line1:stats(),
        line2:code==='结束' ? (mic ? '录音已停止' : '未开启录音') : '请记下右上角代码',
        action:'轻触镜腿重试'},true)
    }
    if (!stopping) return finish(true)
    let timedOut = false
    const timeout = setTimeout(() => { timedOut=true; finish(false) }, 3000)
    stopping.then(ok => {
      clearTimeout(timeout)
      if (ok) recorderBusy = false
      if (!timedOut) finish(ok)
    })
    if (!hidden) show({badge:'结束中',title:'正在停止录音',line1:continuous?'正在关闭麦克风':stats(),
      line2:'已停止发送声音',action:'请稍候'},false)
  }
  const player = audioQueue(()=>new AudioPlayer(), playing=>{
    if (!active) return
    if (playing) {
      played++
      title='正在回答'
      if(!answer) line2='可以直接插话'
    } else {
      title='请继续说'
      if(!answer) line2='麦克风已开启'
    }
    redraw()
  },close)

  function openMic() {
    if (!active || ready) return
    if (recorderBusy) return close('M7','未确认停录')
    ready=true
    start=Date.now()
    title='等待麦克风'
    line1='请允许录音';line2=hooks.panel?'已连接编程通道':'已连接 Rax Link'
    redraw()
    try {
      mic=wx.media.getRecorderManager()
      if (!mic) return close('M1','无法获取麦克风')
      recorderBusy = true
      mic.onError(()=>close('M2','请检查录音权限'))
      mic.onStop(()=>{ if (active) close('M5','录音意外结束') })
      if (mic.onInterruptionBegin) mic.onInterruptionBegin(()=>close('M4','录音被打断'))
      mic.onFrameRecorded(({frameBuffer})=>{
        if (!active || !frameBuffer || !frameBuffer.byteLength) return
        if (!continuous && Date.now()-start >= 90000) return close('结束','本轮已结束')
        try {
          lastFrame=Date.now()
          const input = convert(frameBuffer, lastFrame)
          if (!input) return
          socket.send(input)
          if (!sent++) {
            title=hooks.panel?'正在同步':'请说话'
            line1=hooks.panel?'稍候再说话':'试试「请你从一数到十」'
            line2='麦克风已开启'
            redraw()
          }
        } catch (_) { close('N5','音频发送失败') }
      })
      starting = Promise.resolve(mic.start({sampleRate:16000,numberOfChannels:1,format:'pcm',frameSize:40}))
      starting.then(() => { starting=null }, () => {
        starting=null
        close('M2','无法开始录音')
      })
    } catch (_) {close('M1','请在全屏打开')}
  }
  let parts=[], size=0, firstBuffer=true, answer=''
  function flush(){
    if(!size)return
    const pcm=new Uint8Array(size)
    let at=0
    for(const part of parts){pcm.set(part,at);at+=part.length}
    parts=[];size=0
    firstBuffer=false
    player.push(pcm)
  }
  function cancel(){
    cutPending=cutPending||player.pending()
    parts=[];size=0;firstBuffer=true;player.clear()
  }
  function control(code){
    lastServer=Date.now()
    if(code==='limit')close('结束','本轮已结束')
    if(code==='busy')close('S2','测试通道正忙')
    if(code==='format')close('M6','采样格式异常')
    if(code==='service')close('S1','网关暂不可用')
  }
  function receive(e){
    if(!active)return
    lastServer=Date.now()
    switch(e.type){
      case 'hearing':
        if(continuous){hearingUntil=Date.now()+3500;redraw()}
        return
      case 'panel':
        if(hooks.panel){hearingUntil=0;panel=e.view;redraw()}
        return
      case 'voice.ready':return openMic()
      case 'playback.clear':
      case 'response.interrupted':return cancel()
      case 'turn.started':
        cancel()
        if(cutPending)cuts++
        cutPending=false
        answer=''
        title='正在听';line1='请继续说，停顿后会回复'
        line2=cuts?'已打断 '+cuts+' 次':'麦克风已开启'
        break
      case 'voice.state':
        if(e.state!=='processing'||title!=='正在听')return
        title='识别中';line1='已收到语音'
        break
      case 'transcript.final':
        if(e.role==='user'){
          if(hooks.switchMode && hooks.switchMode(e.content))return close('结束','本轮已结束')
          turns++
          title='已听到'
          line1='你说  '+short(e.content)
          line2='正在生成回答'
        }else if(e.role==='assistant'){
          answer=short(e.content)
          line2='回答  '+answer
        }
        break
      case 'audio.delta':{
        const pcm=decode(e.audio)
        parts.push(pcm)
        size+=pcm.length
        if(size>=(firstBuffer?5760:24000))flush()
        return
      }
      case 'audio.done':
        flush()
        if(!player.pending())title='请继续说'
        break
      case 'error':return close('S1','服务暂不可用')
      default:return
    }
    redraw()
  }
  function tick() {
    if (!active) return
    const now=Date.now()
    if (!ready && now-start>12000) return close('N2','连接超时')
    if (ready && !continuous && now-start>=90000) return close('结束','本轮已结束')
    if (ready && !sent && now-start>12000) return close('M3','无麦克风数据')
    if (ready && sent && now-lastFrame>4000) return close('M5','录音中断')
    if (ready && sent && now-lastServer>9000) return close('N7','服务无回音')
    if(continuous){
      if(hearingUntil&&now>=hearingUntil){hearingUntil=0;redraw()}
    }else if (ready) redraw()
  }
  return {
    begin() {
      if (!active || ticker != null) return
      if (recorderBusy) return close('M7','未确认停录')
      redraw()
      ticker=setInterval(tick,500)
      try {
        socket=connect(receive,control,close)
      } catch (_) {close('N1','网络连接失败')}
    },
    press(dir) {
      if(!active)return
      if(continuous)return
      if(!hooks.panel || !sent || !panel || panel.tap==='end'&&!dir){
        if(!dir)close('结束','本轮已结束')
        return
      }
      if(!panel.nonce)return
      try{socket.gesture(panel.nonce,dir||0)}catch(_){close('N5','操作未送达')}
    },
    stop() {close('结束','本轮已结束')},
    dispose() {close('结束','',true)}
  }
}
