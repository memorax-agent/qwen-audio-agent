// Distinguish "still in transit" from a stalled connection. Each watermark
// refers to the same 40 ms input frames, including trailing silence.
export class Receipts{
  constructor(){
    this.sent=0;this.received=0;this.processed=null
    this.times=new Map()
    this.networkAt=0;this.readerAt=0
  }
  append(at){
    if(this.sent===this.received)this.networkAt=at
    if(this.processed===this.received)this.readerAt=at
    this.times.set(++this.sent,at)
    return this.sent
  }
  update({frames,consumed},now){
    const previous=this.covered()
    if(Number.isInteger(frames)&&frames>this.received&&frames<=this.sent){
      if(this.processed===this.received)this.readerAt=now
      this.received=frames
      this.networkAt=now
    }
    if(Number.isInteger(consumed)&&consumed>=0&&consumed<=this.received&&
       (this.processed==null||consumed>this.processed)){
      this.processed=consumed;this.readerAt=now
    }
    for(let i=previous+1;i<=this.covered();i++)this.times.delete(i)
  }
  covered(){return this.processed??this.received}
  state(now){
    const age=n=>Math.max(0,now-(this.times.get(n+1)??now))
    const network=age(this.received)
    const processing=this.received>this.covered()?age(this.covered()):0
    if(network>=8000&&now-this.networkAt>=8000)return 'noAck'
    if(processing>=8000&&now-this.readerAt>=8000)return 'asrStalled'
    if(Math.max(network,processing)>=15000)return 'backlog'
    if(network>=1800)return 'sending'
    if(processing>=1800)return 'recognizing'
    return 'ok'
  }
  // Wait until speech and at least 600 ms of subsequent silence have been
  // consumed. Late receipts alone must never create a failed turn.
  settled(signal,now){
    return !!signal&&now-signal.last>=1500&&this.covered()>=signal.end+15
  }
}
