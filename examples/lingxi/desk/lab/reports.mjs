import {randomBytes,timingSafeEqual} from 'node:crypto'
import {mkdirSync,readdirSync,statSync,unlinkSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {WebSocketServer} from 'ws'
import nacl from '../../nacl.js'
import {channel} from '../../link.js'

// Private, write-only mailbox. No report is served as an HTTP asset. Only
// accept known fields, with independent size limits on JSON and microphone PCM.
const day=86400000,maxText=1500000,maxPcm=60*32000
const pick=(r,fields)=>Object.fromEntries(fields.flatMap(key=>{
  const v=r?.[key]
  return typeof v==='string'?[[key,v.slice(0,1300)]]:
    typeof v==='boolean'||Number.isFinite(v)?[[key,v]]:[]
}))
export function cleanReport(data){
  if(data?.environment!=='rv301-v9-simulated'||![1,2].includes(data.version)||
     !Array.isArray(data.turns)||data.turns.length>300)throw Error('format')
  const turns=data.turns.map(r=>{
    if(!Number.isFinite(r.at)||typeof r.code!=='string')throw Error('turn')
    const row=pick(r,'at id source before sample original partial text suggestion vad asr routeMs chat audio ms code detail screen target mode peak frames rtt expected passed question answer answerMs operation tool planMs'.split(' '))
    if(r.issue)row.issue=pick(r.issue,['category','note'])
    if(r.clip)row.clip=pick(r.clip,['startMs','endMs','partial'])
    if(r.transport)row.transport=pick(r.transport,['id','route','sent','received','processed'])
    for(const k of ['fromPage','toPage'])if(r[k])row[k]=String(r[k]).slice(0,1600)
    return row
  })
  const events=(Array.isArray(data.events)?data.events:[]).slice(-360).map(e=>
    pick(e,['at','route','id','event','sent','received','processed','rtt','page','code']))
  return {version:data.version,environment:data.environment,turns,events}
}
export function createMailbox(dir,keys,ticket){
  const root=resolve(dir,'reports')
  mkdirSync(root,{recursive:true,mode:0o700})
  function expire(){
    let total=0
    for(const f of readdirSync(root)){
      if(!/^[a-f0-9]{12}\.(json|pcm)$/.test(f))continue
      const path=resolve(root,f),st=statSync(path)
      if(Date.now()-st.mtimeMs>=day)unlinkSync(path)
      else total+=st.size
    }
    return total
  }
  expire()
  setInterval(()=>{try{expire()}catch{}},60000).unref()
  const server=new WebSocketServer({noServer:true,maxPayload:33000,perMessageDeflate:false})
  server.on('connection',ws=>{
    const challenge=randomBytes(16)
    let wire,packet,offset=0,size=0,done=false
    const deadline=setTimeout(()=>ws.terminate(),60000)
    function send(data){ws.send(wire.wrap(Buffer.from(JSON.stringify(data))))}
    ws.on('close',()=>{clearTimeout(deadline);wire?.clear();packet?.fill(0)})
    ws.on('error',()=>ws.terminate())
    ws.on('message',(raw,binary)=>{
      try{
        if(!binary||done)return ws.terminate()
        if(!wire){
          if(raw.length!==80)return ws.terminate()
          wire=channel(nacl.box.before(raw.subarray(0,32),keys.secretKey),challenge,false)
          if(!timingSafeEqual(wire.open(raw.subarray(32)),ticket))return ws.terminate()
          return send({next:0})
        }
        const part=Buffer.from(wire.open(raw))
        if(!packet){
          const {json,pcm}=JSON.parse(part.toString())
          if(!Number.isInteger(json)||json<1||json>maxText||!Number.isInteger(pcm)||pcm<0||pcm>maxPcm||pcm%1280)throw Error()
          size=json
          packet=Buffer.alloc(json+pcm)
          return send({start:true})
        }
        if(!part.length||part.length>32768||offset+part.length>packet.length)throw Error()
        part.copy(packet,offset);offset+=part.length
        if(offset<packet.length)return send({next:offset})
        const data=cleanReport(JSON.parse(packet.subarray(0,size).toString()))
        for(const row of data.turns){
          const c=row.clip
          if(c&&!(Number.isInteger(c.startMs)&&Number.isInteger(c.endMs)&&
              c.startMs>=0&&c.startMs<c.endMs&&c.endMs<=(packet.length-size)/32))delete row.clip
        }
        if(expire()>100*1024*1024)throw Error()
        const id=randomBytes(6).toString('hex'),path=resolve(root,id)
        data.received=Date.now()
        if(packet.length>size){
          data.audio={rate:16000,format:'s16le',seconds:(packet.length-size)/32000}
          writeFileSync(path+'.pcm',packet.subarray(size),{flag:'wx',mode:0o600})
        }
        writeFileSync(path+'.json',JSON.stringify(data),{flag:'wx',mode:0o600})
        done=true
        send({saved:id})
        ws.close()
      }catch{ws.close(1008)}
    })
    ws.send(challenge)
  })
  return server
}
