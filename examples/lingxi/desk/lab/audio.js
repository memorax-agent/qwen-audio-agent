// Integrate samples across block boundaries. Every outgoing frame is 40 ms,
// including on devices whose native sampling rate is 44.1 kHz.
export function framer(sampleRate,deliver){
  const width=sampleRate/16000
  let left=width,total=0,frame=new Int16Array(640),i=0
  function put(samples){
    for(const value of samples){
      let weight=1
      while(weight>1e-8){
        const part=Math.min(left,weight)
        weight-=part
        left-=part
        total+=value*part
        if(left<1e-8){
          frame[i++]=Math.round(32767*Math.max(-1,Math.min(1,total/width)))
          left=width;total=0
          if(i===640){
            deliver(frame)
            i=0;frame=new Int16Array(640)
          }
        }
      }
    }
  }
  return {put,flush(){if(i)deliver(frame);i=0;total=0;left=width;frame=new Int16Array(640)}}
}
let ctx,load,stream,input,node,gain,generation=0,end=0,frames
const playing=new Set()
export async function enable(){
  if(!ctx)ctx=new AudioContext({latencyHint:'interactive'})
  if(ctx.state!=='running')await ctx.resume()
  return ctx
}
export async function listen(deliver,failed){
  const epoch=++generation
  if(!navigator.mediaDevices?.getUserMedia)throw Error('请用 HTTPS 链接在系统浏览器中打开，或改用语音样本。')
  const context=await enable()
  if(generation!==epoch)return
  if(context.audioWorklet){
    load??=context.audioWorklet.addModule(globalThis.labWorklet||'/capture.js').then(()=>true,()=>false)
    await load
    if(generation!==epoch)return
  }
  const media=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true},video:false})
  if(generation!==epoch){media.getTracks().forEach(t=>t.stop());return}
  stream=media
  media.getAudioTracks()[0].onended=failed
  input=context.createMediaStreamSource(media)
  frames=framer(context.sampleRate,deliver)
  if(context.audioWorklet){
    if(await load&&generation===epoch){
      node=new AudioWorkletNode(context,'input')
      node.port.onmessage=e=>{if(generation===epoch)frames.put(e.data)}
    }
  }
  if(generation!==epoch)return
  if(!node){
    node=context.createScriptProcessor(2048,1,1)
    node.onaudioprocess=e=>{if(generation===epoch)frames.put(e.inputBuffer.getChannelData(0))}
  }
  gain=context.createGain();gain.gain.value=0
  input.connect(node).connect(gain).connect(context.destination)
}
export function silence(flush=false){
  generation++
  for(const track of stream?.getTracks()||[])track.stop()
  for(const x of [input,node,gain])x?.disconnect()
  if(node?.port)node.port.close()
  else if(node)node.onaudioprocess=null
  stream=input=gain=node=null
  const f=frames
  frames=null
  if(flush)f?.flush()
}
export async function decode(bytes){
  const context=await enable()
  const data=await context.decodeAudioData(bytes)
  if(data.duration>30||data.duration<0.08)throw Error('请使用 0.08 到 30 秒的单句录音。')
  const result=[]
  const f=framer(data.sampleRate,x=>result.push(x))
  const mono=data.getChannelData(0)
  for(let i=1;i<data.numberOfChannels;i++){
    const ch=data.getChannelData(i)
    for(let j=0;j<mono.length;j++)mono[j]+=ch[j]
  }
  if(data.numberOfChannels>1)for(let j=0;j<mono.length;j++)mono[j]/=data.numberOfChannels
  f.put(mono);f.flush()
  return result
}
export function clearAudio(){
  for(const node of playing)node.stop()
  playing.clear();end=0
}
export function output(audio){
  if(!ctx||ctx.state!=='running')return false
  const pcm=new Int16Array(Uint8Array.from(atob(audio),c=>c.charCodeAt(0)).buffer)
  const b=ctx.createBuffer(1,pcm.length,24000)
  const samples=b.getChannelData(0)
  for(let i=0;i<pcm.length;i++)samples[i]=pcm[i]/32768
  const src=ctx.createBufferSource()
  src.buffer=b
  src.connect(ctx.destination)
  playing.add(src)
  src.onended=()=>playing.delete(src)
  end=Math.max(ctx.currentTime+.03,end)
  src.start(end);end+=b.duration
  return true
}
