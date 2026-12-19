// Only a paired tab from the current lab origin gets this MessagePort.
// Forward opaque, already boxed packets to this origin's two fixed endpoints.
// The microphone, audio processing and decision UI remain in the visible tab.
export function servePort(control){
  const peers=new Map()
  function release(){
    for(const s of peers.values())s.close()
    control.close()
    window.removeEventListener('pagehide',release)
  }
  window.addEventListener('pagehide',release)
  control.onmessage=e=>{
    const port=e.ports[0]
    if(!port)return
    const path=e.data
    if(!['/voice','/report'].includes(path)){port.close();return}
    peers.get(path)?.close()
    const s=new WebSocket('ws://'+location.host+path)
    s.binaryType='arraybuffer'
    peers.set(path,s)
    s.onmessage=({data})=>port.postMessage(data,[data])
    s.onclose=()=>{
      port.postMessage('closed')
      port.close()
      if(peers.get(path)===s)peers.delete(path)
    }
    port.onmessage=({data})=>{
      if(!(data instanceof ArrayBuffer)||s.readyState!==1||s.bufferedAmount>128000){
        s.close()
        return
      }
      s.send(data)
      port.postMessage({sent:data.byteLength,pending:s.bufferedAmount})
    }
    port.onmessageerror=()=>s.close()
  }
  return release
}

export class LinkedSocket{
  constructor(control,path){
    const {port1,port2}=new MessageChannel()
    this.port=port1
    this.readyState=0
    this.pending=this.waiting=0
    control.postMessage(path,[port2])
    port1.onmessage=({data})=>{
      if(data==='closed')return this.close()
      if(data instanceof ArrayBuffer){
        this.readyState=1
        this.onmessage?.({data})
      }else{
        this.waiting-=data.sent
        this.pending=data.pending
      }
    }
    port1.onmessageerror=()=>this.close()
  }
  get bufferedAmount(){return this.waiting+this.pending}
  send(bytes){
    const data=bytes.slice().buffer
    this.waiting+=data.byteLength
    this.port.postMessage(data,[data])
  }
  close(){
    if(this.readyState===3)return
    this.readyState=3
    this.port.postMessage('close')
    this.port.close()
    this.onclose?.()
  }
}
