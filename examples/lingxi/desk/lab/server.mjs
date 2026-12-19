import {browserNacl} from '../../browser-nacl.mjs'
import {createServer} from 'node:http'
import {readFileSync,mkdirSync} from 'node:fs'
import {randomBytes,timingSafeEqual,createHash} from 'node:crypto'
import {gzipSync} from 'node:zlib'
import {resolve} from 'node:path'
import {WebSocketServer} from 'ws'
import nacl from '../../nacl.js'
import {channel} from '../../link.js'
import {secret} from '../pair.mjs'
import {createVoiceMemory} from '../memory.mjs'
import {createInteraction} from '../interaction.mjs'
import {connectEars} from '../service.mjs'
import {createGuide} from '../guide.mjs'
import {simulatedSessions} from './fixture.mjs'
import {portablePage} from './portable.mjs'
import {createMailbox} from './reports.mjs'

process.umask(0o077)
const dir=resolve('run/lab')
mkdirSync(dir,{recursive:true,mode:0o700})
const keys=nacl.box.keyPair.fromSecretKey(new Uint8Array(secret(resolve(dir,'key'))))
const ticket=secret(resolve(dir,'ticket'))
function publicEndpoint(){
  let stamped
  try{stamped=readFileSync(resolve(dir,'https'),'utf8')}catch{return null}
  const [at,origin]=stamped.split(' ')
  const until=Number(at)+3600000
  return /^https:\/\/[a-z0-9-]+\.free\.pinggy\.net$/.test(origin)&&until>Date.now()?{origin,until}:null
}
if(process.argv.includes('--invite')){
  process.stdout.write(Buffer.concat([keys.publicKey,ticket]).toString('base64url'))
  process.exit(0)
}
const guide=createGuide({key:readFileSync('run/llm.key','utf8').trim()})
const assets=new Map()
function file(path,url,type){
  assets.set(url,{body:readFileSync(new URL(path,import.meta.url)),type})
}
file('index.html','/','text/html; charset=utf-8')
file('style.css','/style.css','text/css')
for(const f of ['lab','audio','capture','screen','relay','progress','journal'])file(f+'.js','/'+f+'.js','text/javascript')
file('../../link.js','/link.js','text/javascript')
assets.set('/nacl.js',{body:Buffer.from(browserNacl()),type:'text/javascript'})
for(const name of ['name','back','idle','noise','unknown']){
  assets.set('/audio/'+name+'.wav',{body:readFileSync(resolve(dir,name+'.wav')),type:'audio/wav'})
}
assets.set('/desktop.html',{body:portablePage(assets),type:'text/plain; charset=utf-8'})
const page=portablePage(assets,false)
const script=page.toString().split('<script type="module">')[1].split('</script>')[0]
const integrity=createHash('sha256').update(script).digest('base64')
assets.get('/').body=page
for(const a of assets.values())a.gzip=gzipSync(a.body)
const server=createServer((req,res)=>{
  const item=assets.get(req.url)
  if(!item||!['GET','HEAD'].includes(req.method)){
    res.writeHead(404);res.end();return
  }
  const compressed=/\bgzip\b/.test(req.headers['accept-encoding']||'')
  const body=compressed?item.gzip:item.body
  res.writeHead(200,{'Content-Type':item.type,'Content-Length':body.length,'Vary':'Accept-Encoding',
    ...(compressed?{'Content-Encoding':'gzip'}:{}),
    'Content-Security-Policy':"default-src 'self'; worker-src 'self' blob:; script-src 'self' blob: 'sha256-"+integrity+"'; connect-src 'self' ws://127.0.0.1:* wss:; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:",
    'Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff',
    'Permissions-Policy':'microphone=(self), camera=(), geolocation=()','Cache-Control':'no-store'})
  res.end(req.method==='HEAD'?undefined:body)
})
const sockets=new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false})
const reports=createMailbox(dir,keys,ticket)
server.on('upgrade',(req,socket,head)=>{
  const handler=req.url==='/voice'?sockets:req.url==='/report'?reports:null
  if(!handler||handler.clients.size>=(handler===reports?4:16))return socket.destroy()
  const origin=req.headers.origin
  if(!origin||!(origin==='https://'+req.headers.host||origin==='http://'+req.headers.host||origin==='null'))return socket.destroy()
  handler.handleUpgrade(req,socket,head,ws=>handler.emit('connection',ws))
})
let count=0
sockets.on('connection',ws=>{
  const challenge=randomBytes(16)
  let wire,ears,session,closed=false,ready=false,source='voice',lastSeen=Date.now()
  let ops=Promise.resolve(),n=0,rate=0,stamp=Date.now(),lastAck=0,frames=0
  let consumed=null,ackTimer,notified=0,maxGap=0
  const id=randomBytes(5).toString('hex')
  function stats(reason){
    if(!ready)return
    console.log(JSON.stringify({id,reason,frames,consumed,maxGap,source,queued:ws.bufferedAmount}))
    maxGap=0
  }
  function acknowledge(){
    clearTimeout(ackTimer)
    if(closed||!ready||notified===frames)return
    notified=frames;lastAck=Date.now()
    send({type:'ack',frames,consumed})
    if(ears.readyState===1)ears.send(JSON.stringify({type:'lab.progress',frames}))
  }
  let allowance=15
  const watchdog=setInterval(()=>{
    allowance=15
    if(ready&&frames&&Date.now()-stamp<5100)stats('stream')
    if(Date.now()-lastSeen>(ready?60000:10000))return close('timeout')
    if(ws.readyState===1)ws.ping()
  },5000)
  ws.on('pong',()=>{if(ready)lastSeen=Date.now()})
  function send(packet){
    if(closed||ws.readyState!==1||!wire)return
    if(ws.bufferedAmount>2000000)return close('backpressure')
    ws.send(wire.wrap(Buffer.from(JSON.stringify(packet))))
  }
  function close(reason){
    if(closed)return
    if(reason&&wire&&ws.readyState===1&&ws.bufferedAmount<2000000){
      ws.send(wire.wrap(Buffer.from(JSON.stringify({type:'exit',code:reason}))))
    }
    stats(reason||'disconnect')
    closed=true
    clearTimeout(ackTimer)
    clearInterval(watchdog)
    if(ears){count--;ears.close()}
    session?.close()
    wire?.clear()
    ws.close()
  }
  function serial(fn){
    if(++n>8)return close('rate')
    ops=ops.then(()=>!closed&&fn()).catch(()=>close('service')).finally(()=>{n--})
  }
  function start(){
    if(count>=4)return close('busy')
    ears=connectEars(resolve('run/desk'),true,9)
    count++
    ears.on('error',()=>close('asr'))
    ears.on('close',()=>close('asr'))
    ears.on('open',()=>{
      if(closed)return
      session=createInteraction({api:simulatedSessions(),memory:createVoiceMemory({lab:true}),guide,serial,ears,send,close,
        observe:event=>send({type:'trace',event})})
      serial(async()=>{
        await session.open()
        ready=true
        send({type:'ready',id})
        ears.send(JSON.stringify({type:'lab.progress',frames:0}))
      })
    })
    ears.on('message',raw=>{
      if(closed)return
      const value=raw.toString()
      if(value.startsWith('consumed:')){
        const position=Number(value.slice(9))
        if(Number.isInteger(position)&&position>=0&&position<=frames&&position>=(consumed??0)){
          consumed=position
          send({type:'ack',frames,consumed})
        }
        return
      }
      try{session.receive(value,source)}catch{close('asr')}
    })
  }
  ws.on('message',(raw,binary)=>{
    if(closed)return
    try{
      if(!binary)return close()
      if(!wire){
        if(raw.length!==80)return close()
        const shared=nacl.box.before(raw.subarray(0,32),keys.secretKey)
        wire=channel(shared,challenge,false)
        if(!timingSafeEqual(wire.open(raw.subarray(32)),ticket))return close('denied')
        return start()
      }
      if(!ready)return close('notReady')
      const body=Buffer.from(wire.open(raw))
      lastSeen=Date.now()
      if(body[0]===0){
        if(body.length!==1282||body[1]>2)return close('format')
        source=['voice','sample','upload'][body[1]]
        if(frames)maxGap=Math.max(maxGap,lastSeen-stamp)
        rate=Math.max(0,rate-38*(lastSeen-stamp))+1280
        stamp=lastSeen
        if(rate>320000||ears.bufferedAmount>480000)return close('rate')
        ears.send(JSON.stringify({type:'input_audio_buffer.append',audio:body.subarray(2).toString('base64')}))
        frames++
        if(stamp-lastAck>=250)acknowledge()
        else if(notified===frames-1)ackTimer=setTimeout(acknowledge,250-(stamp-lastAck))
        return
      }
      if(body.length>2048)return close('format')
      const request=JSON.parse(body.toString())
      if(request.type==='ping')return send({type:'pong',at:request.at,frames,consumed,public:publicEndpoint()})
      if(request.type!=='text'||typeof request.text!=='string'||request.text.length>350||!request.text.trim())return close('format')
      if(--allowance<0||!session.text(request.text.trim(),request.button?'button':'text'))send({type:'busy'})
    }catch{close('invalid')}
  })
  ws.on('close',()=>close())
  ws.on('error',()=>close())
  ws.send(challenge)
})
server.listen(Number(process.env.LINGXI_LAB_PORT||18780),'127.0.0.1',()=>console.log('Lingxi web lab ready'))
process.on('SIGTERM',()=>{for(const group of [sockets,reports])for(const ws of group.clients)ws.close();server.close();setTimeout(()=>process.exit(),500).unref()})
