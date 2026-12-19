import {initiate} from './link.js'
import {deskInvite} from './desk-invite.js'

function identity(){
  const key='lingxi.install.v1'
  let id=localStorage.getItem(key)
  if(!id){
    const bytes=crypto.getRandomValues(new Uint8Array(32))
    id=''
    for(const byte of bytes)id+=('0'+byte.toString(16)).slice(-2)
    localStorage.setItem(key,id)
    if(localStorage.getItem(key)!==id)throw Error('storage')
  }
  if(!/^[0-9a-f]{64}$/.test(id))throw Error('storage')
  return id
}
function ascii(value){
  const s=JSON.stringify(value)
  const bytes=new Uint8Array(s.length)
  for(let i=0;i<s.length;i++)bytes[i]=s.charCodeAt(i)
  return bytes
}
const failures={
  denied:['D2','设备尚未授权'],locked:['D3','配对已锁定'],asr:['D4','识别暂不可用'],
  codex:['D5','请核对原会话'],rate:['D6','数据传输异常'],busy:['S2','编程通道占用']
}
export function connectDesk(event,control,fail,version=6){
  let id
  try{id=identity()}catch(_){
    setTimeout(()=>fail('D1','本地存储不可用'),0)
    return {close(){}}
  }
  const {endpoint,pin,ticket}=deskInvite
  const socket=new WebSocket(endpoint)
  let wire,closed=false
  function push(bytes){
    if(closed||!wire||socket.bufferedAmount>120000)throw Error('offline')
    socket.send(wire.wrap(bytes).slice().buffer)
  }
  socket.onerror=()=>{if(!closed)fail('N1','编程连接失败')}
  socket.onclose=()=>{if(!closed)fail('N3','编程连接断开')}
  socket.onmessage=({data})=>{
    if(closed)return
    try{
      const raw=new Uint8Array(data)
      if(!wire){
        const hello=initiate(raw,pin,ticket,n=>crypto.getRandomValues(new Uint8Array(n)))
        wire=hello.wire
        socket.send(hello.hello.buffer)
        return
      }
      const message=JSON.parse(new TextDecoder().decode(wire.open(raw)))
      if(message.type==='identify')return push(ascii({type:'install',id,version}))
      if(message.type==='ready')return event({type:'voice.ready'})
      if(message.type==='beat')return control('stats')
      if([7,8,9].includes(version)&&['hearing','audio.delta','audio.done','playback.clear'].includes(message.type))return event(message)
      if(message.type==='view')return event({type:'panel',view:message.view})
      if(message.type==='exit'){
        if(message.code==='end'||message.code==='limit')return control('limit')
        const error=failures[message.code]||['D5','请核对原会话']
        return fail(error[0],error[1])
      }
    }catch(_){fail('K2','数据校验失败')}
  }
  return {
    send(pcm){
      const msg=new Uint8Array(pcm.length+1)
      msg.set(pcm,1)
      push(msg)
    },
    gesture(nonce,dir){push(ascii({type:'gesture',nonce,dir}))},
    close(){
      closed=true
      if(wire)wire.clear()
      socket.close()
    }
  }
}
