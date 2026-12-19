"""Loopback-only MOSS official streaming engine, serialized GPU ownership."""
import sys
sys.modules['kernels'] = None
import asyncio,concurrent.futures,contextlib,hashlib,json,logging,os,queue,threading,time,uuid
from pathlib import Path
import numpy as np,soundfile as sf,torch
from aiohttp import web,WSMsgType
from transformers import AutoTokenizer,AutoModel
from example_llm_stream_to_tts import (MossTTSRealtime,MossTTSRealtimeProcessor,MossTTSRealtimeInference,MossTTSRealtimeStreamingSession,AudioStreamDecoder,decode_audio_frames,flush_decoder)
ROOT=Path(__file__).resolve().parents[1]
CONFIG=json.loads(Path(os.environ.get('RAX_TTS_CONFIG',ROOT/'voice/tts_config.json')).read_text())
log=logging.getLogger('rax.moss.server');logging.basicConfig(level=logging.INFO)
class Cancelled(Exception):pass
class CheckedInference(MossTTSRealtimeInference):
    cancelled=None
    def step(self,*a,**kw):
        if self.cancelled and self.cancelled.is_set():raise Cancelled()
        return super().step(*a,**kw)
    def prefill(self,*a,**kw):
        if self.cancelled and self.cancelled.is_set():raise Cancelled()
        return super().prefill(*a,**kw)
class Engine:
    def __init__(self):
        torch.set_num_threads(4);torch.manual_seed(0)
        device=torch.device('cuda:0');self.device=device
        x=torch.randn(32,32,device=device);assert torch.isfinite(x@x).all()
        log.info('kernel_witness device=%s',torch.cuda.get_device_name())
        modeldir=ROOT/'runtime/moss-realtime/models'
        self.tokenizer=AutoTokenizer.from_pretrained(modeldir/'MOSS-TTS-Realtime',trust_remote_code=True)
        self.processor=MossTTSRealtimeProcessor(self.tokenizer)
        self.model=MossTTSRealtime.from_pretrained(modeldir/'MOSS-TTS-Realtime',attn_implementation='sdpa',torch_dtype=torch.bfloat16).eval().to(device)
        self.codec=AutoModel.from_pretrained(modeldir/'MOSS-Audio-Tokenizer',trust_remote_code=True).eval().to(device)
        ref=ROOT/'voice'/CONFIG['reference_audio']['path'];assert hashlib.sha256(ref.read_bytes()).hexdigest()==CONFIG['reference_audio']['sha256']
        w,sr=sf.read(ref,always_2d=True);w=torch.tensor(w.mean(1),dtype=torch.float32)[None]
        if sr!=24000:
            import torchaudio
            w=torchaudio.functional.resample(w,sr,24000)
        with torch.inference_mode():prompt=self.codec.encode(w[None].to(device),chunk_duration=.24)['audio_codes'].cpu().numpy().squeeze(1)
        self.infer=CheckedInference(self.model,self.tokenizer,max_length=CONFIG.get('max_speech_steps',1500))
        self.session=MossTTSRealtimeStreamingSession(self.infer,self.processor,codec=self.codec,codec_sample_rate=24000,codec_encode_kwargs={'chunk_duration':.24},prefill_text_len=self.processor.delay_tokens_len,**CONFIG['sampling'])
        self.session.set_voice_prompt_tokens(prompt)
        system=self.processor.make_ensemble(prompt);ids=self.tokenizer.encode('<|im_end|>\n<|im_start|>assistant\n');prefix=np.full((len(ids),system.shape[1]),self.processor.audio_channel_pad,dtype=np.int64);prefix[:,0]=ids;self.input_ids=np.concatenate([system,prefix],0)
    def generate(self,q,cancel,emit,rid):
        start=time.monotonic();first=None;nsamples=0;chars=0
        def check():
            if cancel.is_set():raise Cancelled()
        def output(chunks):
            nonlocal first,nsamples
            for v in chunks:
                check();v=np.asarray(v).reshape(-1)
                if not len(v):continue
                if not np.isfinite(v).all():raise RuntimeError('nonfinite PCM')
                if first is None:first=time.monotonic()-start;log.info('first_pcm request=%s seconds=%.3f',rid,first)
                nsamples+=len(v);emit((np.clip(v,-1,1)*32767).astype('<i2').tobytes())
        try:
            check();torch.manual_seed(CONFIG['seed']);torch.cuda.manual_seed_all(CONFIG['seed']);self.infer.cancelled=cancel
            self.session.reset_turn(input_ids=self.input_ids,include_system_prompt=False,reset_cache=True)
            decoder=AudioStreamDecoder(self.codec,chunk_frames=3,overlap_frames=0,decode_kwargs={'chunk_duration':-1},device=self.device)
            with torch.inference_mode(),self.codec.streaming(batch_size=1):
                while True:
                    check()
                    try:chunk=q.get(timeout=.1)
                    except queue.Empty:
                        if time.monotonic()-start>CONFIG.get('request_timeout_s',240):raise TimeoutError('TTS request timeout')
                        continue
                    if chunk is None:break
                    chars+=len(chunk)
                    output(decode_audio_frames(self.session.push_text(chunk),decoder,int(getattr(self.codec,'codebook_size',1024)),self.infer.audio_eos_token))
                check();output(decode_audio_frames(self.session.end_text(),decoder,int(getattr(self.codec,'codebook_size',1024)),self.infer.audio_eos_token))
                for _ in range(CONFIG.get('max_speech_steps',1500)+1):
                    check();frames=self.session.drain(max_steps=1)
                    if not frames:break
                    output(decode_audio_frames(frames,decoder,int(getattr(self.codec,'codebook_size',1024)),self.infer.audio_eos_token))
                    if self.infer.is_finished:break
                else:raise RuntimeError('TTS drain limit')
                output(flush_decoder(decoder))
            if chars and not nsamples:raise RuntimeError('TTS returned no audio')
            if self.infer._step_idx>=self.infer.max_length:raise RuntimeError('TTS generation length limit')
            result=dict(type='done',request_id=rid,audio_samples=nsamples,first_audio_s=first,total_s=time.monotonic()-start,chars=chars)
            emit(result);log.info('complete %s',json.dumps(result))
        except Cancelled:
            log.info('cancelled request=%s seconds=%.3f samples=%d',rid,time.monotonic()-start,nsamples)
        finally:self.infer.cancelled=None
async def lifespan(app):
    app['executor']=concurrent.futures.ThreadPoolExecutor(max_workers=1,thread_name_prefix='moss-gpu')
    app['ready']=False;app['active']=0;app['cancel_events']=set()
    async def initialize():
        loop=asyncio.get_running_loop();app['engine']=await loop.run_in_executor(app['executor'],Engine)
        def warm():
            for i in range(2):
                q=queue.Queue();q.put('当然可以。想听什么类型的故事呢？我可以讲一个温暖的小故事。');q.put(None)
                app['engine'].generate(q,threading.Event(),lambda _:None,'warmup-'+str(i))
        await loop.run_in_executor(app['executor'],warm);app['ready']=True;log.info('READY model=MOSS-TTS-Realtime')
    task=asyncio.create_task(initialize())
    def initialized(t):
        if not t.cancelled() and t.exception():log.error('startup_failed',exc_info=t.exception())
    task.add_done_callback(initialized)
    yield
    for e in app['cancel_events']:e.set()
    await asyncio.gather(task,return_exceptions=True)
    app['executor'].shutdown(wait=True,cancel_futures=True)
async def health(request):
    return web.json_response({'ready':request.app['ready'],'model':'MOSS-TTS-Realtime','active_requests':request.app['active']},status=200 if request.app['ready'] else 503)
async def stream(request):
    app=request.app
    if not app['ready']:raise web.HTTPServiceUnavailable(text='warming')
    if app['active']>=4:raise web.HTTPServiceUnavailable(text='busy')
    ws=web.WebSocketResponse(heartbeat=20,max_msg_size=16384);await ws.prepare(request)
    app['active']+=1;cancel=threading.Event();app['cancel_events'].add(cancel)
    rid=uuid.uuid4().hex;q=queue.Queue(maxsize=256);out=asyncio.Queue(maxsize=32);loop=asyncio.get_running_loop();worker=None;worker_future=None;sender=None
    def emit(item):
        future=asyncio.run_coroutine_threadsafe(out.put(item),loop)
        while True:
            try:future.result(timeout=.1);return
            except concurrent.futures.TimeoutError:
                if cancel.is_set():future.cancel();raise Cancelled()
    def work():
        try:app['engine'].generate(q,cancel,emit,rid)
        except Exception as exc:
            log.exception('generation_failed request=%s',rid)
            if not cancel.is_set():emit({'type':'error','request_id':rid,'message':str(exc)})
    async def send():
        while True:
            item=await out.get()
            if isinstance(item,bytes):await ws.send_bytes(item)
            else:
                await ws.send_json(item)
                if item['type'] in ('done','error'):
                    await ws.close();return
    try:
        await ws.send_json({'type':'ready','request_id':rid,'sample_rate':24000})
        worker_future=app['executor'].submit(work);worker=asyncio.wrap_future(worker_future);sender=asyncio.create_task(send());ended=False;chars=0
        async for msg in ws:
            if msg.type==WSMsgType.TEXT:
                data=json.loads(msg.data);kind=data.get('type')
                if kind=='text' and not ended:
                    text=data.get('text')
                    if not isinstance(text,str):raise ValueError('text must be string')
                    chars+=len(text)
                    if chars>4096:raise ValueError('text too long')
                    q.put_nowait(text)
                elif kind=='end' and not ended:ended=True;q.put_nowait(None)
                elif kind=='cancel':break
                else:raise ValueError('invalid TTS message or input after end')
            elif msg.type==WSMsgType.ERROR:break
    except Exception as exc:
        log.warning('stream_failed request=%s error=%s',rid,exc)
        with contextlib.suppress(Exception):await ws.send_json({'type':'error','message':str(exc)})
    finally:
        cancel.set()
        if sender:sender.cancel();await asyncio.gather(sender,return_exceptions=True)
        if worker:
            if worker_future.cancel():
                await asyncio.gather(worker,return_exceptions=True)
            else:await asyncio.shield(worker)
        app['cancel_events'].discard(cancel);app['active']-=1
        await ws.close()
    return ws
app=web.Application();app.cleanup_ctx.append(lifespan);app.router.add_get('/health',health);app.router.add_get('/stream',stream)
if __name__=='__main__':web.run_app(app,host='127.0.0.1',port=int(os.environ.get('RAX_TTS_PORT','18412')),access_log=None)
