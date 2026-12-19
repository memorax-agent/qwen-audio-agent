// Keep opt-in PCM only in this tab. Sending a report is always a separate action.
export class Tape{
  constructor(){this.frames=[];this.positions=[]}
  clear(){for(const f of this.frames)f.fill(0);this.frames.length=this.positions.length=0}
  put(frame,id,n){
    if(this.frames.length>=1500){
      this.frames.shift().fill(0)
      this.positions.shift()
    }
    this.frames.push(frame.slice())
    this.positions.push({id,n})
  }
  // Map positions in the connection to the actual retained microphone frames.
  // Never use wall time, since reconnects, uploads and padding leave gaps.
  clip(r){
    const id=r.transport?.id
    if(!id||r.source!=='voice'||!Number.isInteger(r.micStart)||!Number.isInteger(r.micEnd))return
    const first=this.positions.findIndex(p=>p.id===id&&p.n>=r.micStart&&p.n<=r.micEnd)
    if(first<0)return
    let last=first
    while(last+1<this.positions.length){
      const next=this.positions[last+1]
      if(next.id!==id||next.n!==this.positions[last].n+1||next.n>r.micEnd)break
      last++
    }
    return {startMs:first*40,endMs:(last+1)*40,
      partial:this.positions[first].n>r.micStart||this.positions[last].n<r.micEnd}
  }
  bytes(){
    const data=new Uint8Array(this.frames.length*1280)
    this.frames.forEach((frame,i)=>data.set(new Uint8Array(frame.buffer),i*1280))
    return data
  }
}
export function sendReport(socket,initiate,key,data,audio,progress){
  return new Promise((resolve,reject)=>{
    const text=new TextEncoder().encode(JSON.stringify(data))
    const encoded=new Uint8Array(text.length+audio.length)
    encoded.set(text);encoded.set(audio,text.length)
    let wire,finished=false,offset=0,header=false
    const timeout=setTimeout(()=>finish(),55000)
    function finish(id){
      if(finished)return
      finished=true;clearTimeout(timeout)
      encoded.fill(0);wire?.clear();socket.close()
      if(id)resolve(id)
      else reject(Error('sync'))
    }
    socket.binaryType='arraybuffer'
    socket.onclose=()=>finish()
    socket.onmessage=event=>{
      try{
        const bytes=new Uint8Array(event.data)
        if(!wire){
          const creds=Uint8Array.from(atob(key.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
          const pair=initiate(bytes,creds.subarray(0,32),creds.subarray(32),n=>crypto.getRandomValues(new Uint8Array(n)))
          wire=pair.wire;socket.send(pair.hello)
          return
        }
        const reply=JSON.parse(new TextDecoder().decode(wire.open(bytes)))
        if(reply.saved)return finish(reply.saved)
        if(!header){
          header=true
          const body={json:text.length,pcm:audio.length}
          return socket.send(wire.wrap(new TextEncoder().encode(JSON.stringify(body))))
        }
        if(!reply.start&&reply.next!==offset)return finish()
        const end=Math.min(encoded.length,offset+32768)
        socket.send(wire.wrap(encoded.subarray(offset,end)))
        offset=end
        progress(Math.floor(offset*100/encoded.length))
      }catch{finish()}
    }
  })
}
