import {createServer} from 'node:http'
import {randomBytes,timingSafeEqual} from 'node:crypto'
import {writeFileSync,mkdirSync,existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import WebSocket,{WebSocketServer} from 'ws'
import nacl from '../nacl.js'
import {channel} from '../link.js'
import {VoiceDesk} from './actions.mjs'
import {LiveDesk} from './live.mjs'
import {createInteraction} from './interaction.mjs'
import {Pairing,secret} from './pair.mjs'

// A phone can check its own network path without identifying an installation,
// opening a microphone, or querying any sessions.
const checkPage=`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>灵犀连接检查</title>
<style>body{background:#101917;color:#e6fff0;font:18px/1.6 system-ui;margin:12vh auto;padding:24px;max-width:30em}h1{font-size:26px;color:#79edb1}p{color:#bbd1cc}</style>
<h1 id="result">正在检查语音连接…</h1>
<p id="hint">网页可以访问，正在测试 WebSocket。</p>
<p>此检查不启用麦克风，不读取会话。</p>
<script>
const socket = new WebSocket('ws://'+location.host+'/desk')
socket.binaryType='arraybuffer'
let finished=false
function finish(ok) {
  if(finished)return
  finished=true
  document.getElementById('result').textContent=ok?'手机连接正常':'网页可达，语音连接失败'
  document.getElementById('hint').textContent=ok?'手机已收到语音服务的握手消息。可以返回眼镜重试。':'请确认当前网络允许 WebSocket 连接。'
  socket.close()
}
socket.onmessage=e=>finish(e.data.byteLength===16)
socket.onerror=socket.onclose=()=>finish(false)
setTimeout(()=>finish(false),6000)
</script></html>`

export function startDesk({dir,api,port,endpoint,createEars,guide,createMemory,trace=()=>{}}){
  const pairing=new Pairing(dir)
  const liveDir=join(dir,'live')
  mkdirSync(liveDir,{recursive:true,mode:0o700})
  const livePair=new Pairing(liveDir)
  const key=nacl.box.keyPair.fromSecretKey(new Uint8Array(secret(join(dir,'key'))))
  const ticket=secret(join(dir,'ticket'))
  // This bootstrap never authorizes a Codex session. A separate one-time
  // passcode binds one random installation key to this private gateway.
  const invite='export const deskInvite='+JSON.stringify({endpoint,pin:[...key.publicKey],ticket:[...ticket]})+'\n'
  writeFileSync(join(dir,'invite.js'),invite,{mode:0o600})
  const server=createServer((req,res)=>{
    if(req.method==='GET'&&req.url==='/check'){
      trace('browser check')
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Frame-Options':'DENY'})
      return res.end(checkPage)
    }
    res.writeHead(404);res.end()
  })
  const clients=new WebSocketServer({server,path:'/desk',maxPayload:32768,perMessageDeflate:false})
  let owner=null
  clients.on('connection',ws=>{
    if(clients.clients.size>6)return ws.terminate()
    let wire,ears,desk,device,deadline,ready=false,paired=false,closed=false
    let live=false,versionNumber,enroll,sequence=0,lastPCM=0,started=false
    trace('websocket open')
    let lastBeat=0,received=0,ops=Promise.resolve(),processing=0
    const challenge=randomBytes(16)
    function send(packet){
      if(closed||ws.readyState!==1)return
      if(ws.bufferedAmount>1300000)return close()
      ws.send(wire.wrap(Buffer.from(JSON.stringify(packet))))
    }
    function close(code){
      if(closed)return
      if(typeof code==='string' && wire && ws.bufferedAmount<65536)send({type:'exit',code})
      closed=true
      clearTimeout(deadline)
      desk?.close()
      if(owner?.socket===ws)owner=null
      trace('closed',code||'disconnect',started?'audio':ready?'ready':'handshake')
      if(ears)ears.terminate()
      if(ws.readyState===1)ws.close()
      wire?.clear()
    }
    function serial(call){
      if(++processing>6)return close('rate')
      ops=ops.then(()=>{if(!closed)return call()}).catch(()=>close('codex')).finally(()=>{processing--})
    }
    function chat(type,text){
      if(ears?.readyState===1)ears.send(JSON.stringify({type,text,serial:++sequence}))
    }
    function watchdog(){
      const left=16000-(Date.now()-lastPCM)
      if(left<=0)return close('timeout')
      deadline=setTimeout(watchdog,left)
    }
    function unlock(result){
      if(result==='denied'||result==='locked')return close(result)
      if(result!=='ok'){
        send({type:'view',view:{title:result==='retry'?'配对码不对':'首次配对',badge:'配对',
          line1:'请读出八位配对码',line2:'逐位念，连贯说完',line3:'仅首次需要',
          action:live?'只读数字 · 离开页面停录':'轻触结束',tap:live?'ignore':'end'}})
        return
      }
      paired=true
      if(versionNumber===9){
        desk=createInteraction({api,guide,memory:createMemory?.(),ears,serial,send,close,observe:event=>{
          // Only stage codes and timing go to the device service log.
          if(event.phase==='result')trace('turn',event.code,event.ms)
        }})
        return desk.open()
      }
      const Desk=live?LiveDesk:VoiceDesk
      desk=new Desk({api,chat,guide,version:versionNumber,publish:view=>
        send({type:'view',view:live?{...view,tap:'ignore',nonce:undefined}:view}),end:()=>close('end')})
      return desk.open()
    }
    function start(deviceId,version){
      if(typeof deviceId!=='string'||!/^[0-9a-f]{64}$/.test(deviceId))return close()
      versionNumber=version
      live=[7,8,9].includes(version)
      // The three V7 retries can finish before a dead socket's 16s watchdog.
      // Let only the same paired device reclaim an interrupted stream.
      if(owner&&!owner.releaseStale(deviceId))return close('busy')
      // Upgrading the same installation keeps its binding. A newly imported
      // project must pass a fresh code. Once bound, only that key is accepted.
      enroll=live||existsSync(livePair.bound)?livePair:pairing
      const result=live&&!existsSync(livePair.bound)&&pairing.check(deviceId)==='ok'?
        livePair.bind(deviceId):enroll.check(deviceId)
      if(result==='denied'||result==='locked')return close(result)
      owner={socket:ws,releaseStale(id){
        if(!paired||device!==id||Date.now()-lastPCM<3500)return false
        close('timeout')
        return true
      }}
      device=deviceId
      ears=createEars(live,versionNumber)
      ears.on('error',()=>close('asr'))
      ears.on('close',()=>close('asr'))
      ears.on('open',()=>{
        if(closed)return
        clearTimeout(deadline)
        lastPCM=Date.now()
        deadline=live?setTimeout(watchdog,16000):setTimeout(()=>close('limit'),91000)
        ready=true
        trace('recognizer ready')
        send({type:'ready'})
        serial(()=>unlock(result))
      })
      ears.on('message',data=>{
        if(closed)return
        const event=data.toString()
        if(versionNumber===9&&paired){
          try{return desk.receive(event)}catch{return close('asr')}
        }
        if(event==='start'){
          if(live){
            if(versionNumber!==9||desk?.inChat){
              desk?.interruptLookup()
              send({type:'hearing'})
            }
            if(desk?.inChat){chat('interrupt');send({type:'playback.clear'})}
          }
          const visible=desk?.nonce||null
          return serial(()=>desk?.speechStart(visible))
        }
        if(live&&event.startsWith('chat:')){
          if(!desk?.inChat)return
          const packet=JSON.parse(event.slice(5))
          if(packet.serial!==sequence)return
          if(packet.audio)return send({type:'audio.delta',audio:packet.audio})
          if(packet.done)return send({type:'audio.done'})
          return desk.answer(packet)
        }
        if(event==='error')return close('asr')
        if(!event.startsWith('text:'))return
        const text=event.slice(5)
        serial(()=>paired?desk.spoken(text):unlock(enroll.check(device,text)))
      })
    }
    deadline=setTimeout(()=>close(),10000)
    ws.on('close',()=>close())
    ws.on('error',()=>close())
    ws.on('message',(raw,binary)=>{
      if(closed)return
      try{
        if(!binary)return close()
        if(!wire){
          if(raw.length!==80)return close()
          const shared=nacl.box.before(raw.subarray(0,32),key.secretKey)
          wire=channel(shared,challenge,false)
          if(!timingSafeEqual(wire.open(raw.subarray(32)),ticket))return close()
          return send({type:'identify'})
        }
        const body=Buffer.from(wire.open(raw))
        if(body[0]===0){
          const now=Date.now()
          received=Math.max(0,received-40*Math.max(0,now-lastPCM))+body.length-1
          lastPCM=now
          if(!ready||body.length<3||body.length%2!==1||received>128000)return close('rate')
          if(ears.readyState!==1||ears.bufferedAmount>128000)return close('asr')
          if(!started){started=true;trace('audio started')}
          ears.send(JSON.stringify({type:'input_audio_buffer.append',audio:body.subarray(1).toString('base64')}))
          if(now-lastBeat>2000){send({type:'beat'});lastBeat=now}
          return
        }
        if(body.length>220)return close()
        const msg=JSON.parse(body.toString())
        if(!device&&msg.type==='install')return start(msg.id,msg.version)
        if(live&&msg.type==='gesture')return
        if(ready&&paired&&msg.type==='gesture'&&typeof msg.nonce==='string'&&[0,1,-1].includes(msg.dir)){
          return serial(()=>desk.gesture({nonce:msg.nonce,dir:msg.dir}))
        }
        close()
      }catch{close()}
    })
    ws.send(challenge)
  })
  server.maxConnections=10
  server.headersTimeout=6000
  server.listen(port,'127.0.0.1')
  return server
}

export function connectEars(dir,live=false,version){
  return new WebSocket('ws+unix://'+resolve(dir,version===9?'ears9.sock':live?'ears7.sock':'ears.sock')+':/',{perMessageDeflate:false})
}
