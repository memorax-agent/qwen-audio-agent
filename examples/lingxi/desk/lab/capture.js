class Input extends AudioWorkletProcessor{
  constructor(){
    super()
    this.chunk=new Float32Array(1024)
    this.index=0
  }
  process(inputs){
    const data=inputs[0][0]
    if(data)for(const x of data){
      this.chunk[this.index++]=x
      if(this.index===this.chunk.length){
        this.port.postMessage(this.chunk,[this.chunk.buffer])
        this.chunk=new Float32Array(1024)
        this.index=0
      }
    }
    return true
  }
}
registerProcessor('input',Input)
