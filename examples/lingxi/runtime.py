"""Rax Link voice profile for a separate RV301 Qwen Audio test session."""
import asyncio, base64, contextlib, hmac, json, logging, os, re, time, uuid
from concurrent.futures import ThreadPoolExecutor
from http import HTTPStatus
from pathlib import Path

import aiohttp
import numpy as np
import sherpa_onnx as so
import torch
from qwen_asr import Qwen3ASRModel, parse_asr_output
from asr_turn_gate import TurnGate
from smart_turn_server import Engine, CONFIG as TURN
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

ROOT = Path(__file__).resolve().parent
TOKEN = (ROOT/'run/model-key').read_text().strip()
LLM_KEY = (ROOT/'run/llm.key').read_text().strip()
ASR = json.loads((ROOT/'voice/asr_config.json').read_text())
TTS = json.loads((ROOT/'voice/tts_config.json').read_text())
PROFILE = json.loads((ROOT/'profile.json').read_text())
RECOG = ThreadPoolExecutor(1,'rax-asr')
EOT = ThreadPoolExecutor(1,'rax-turn')
PROMPT = ('你是眼镜上的语音助手。用自然简洁的普通话回答，通常一到三句，避免格式标记、表情和特殊符号。'
          '这是隔离的语音测试，不能访问其他会话、记忆、网络和外部工具。用户想听复述时照原话念。')

def uid(prefix):
    return prefix + '_' + uuid.uuid4().hex[:22]

def vad():
    c = so.VadModelConfig()
    c.silero_vad.model = str(ROOT.parent/'voice/models/silero_vad.onnx')
    c.silero_vad.min_speech_duration = PROFILE['min_speech_s']
    c.silero_vad.min_silence_duration = PROFILE['min_silence_s']
    c.silero_vad.threshold = 0.5
    c.silero_vad.max_speech_duration = 45
    c.sample_rate, c.num_threads = 16000, 1
    return so.VoiceActivityDetector(c, buffer_size_in_seconds=60)

class Stream:
    """Cumulative 2 s Qwen3-ASR chunks, no hints. Only the final text goes to the LLM."""
    def __init__(self):
        self.last = ''
        self.chunks = 0
        self.samples = 0
        self.text = ''
        self.closed = False

    @torch.inference_mode()
    def decode(self, pcm, context=''):
        if self.closed or len(pcm) <= self.samples:
            return self.text
        prefix = ''
        if self.chunks >= PROFILE['unfixed_chunk_num']:
            tok = asr.processor.tokenizer
            ids = tok.encode(self.last)
            k = PROFILE['unfixed_token_num']
            while len(ids) > k:
                prefix = tok.decode(ids[:-k])
                if '\ufffd' not in prefix:
                    break
                prefix = ''
                k += 1
        audio = np.frombuffer(pcm,'<i2').astype(np.float32) / 32768
        prompt = asr._build_text_prompt(context=context,force_language=ASR['language']) + prefix
        inputs = asr.processor(text=[prompt],audio=[audio],return_tensors='pt',padding=True)
        inputs = inputs.to(asr.model.device).to(asr.model.dtype)
        result = asr.model.generate(**inputs,max_new_tokens=64 if context else 256,do_sample=False)
        tokens = result.sequences[:,inputs.input_ids.shape[1]:]
        self.last = prefix + asr.processor.batch_decode(tokens,skip_special_tokens=True,
            clean_up_tokenization_spaces=False)[0]
        _,text = parse_asr_output(self.last,user_language=ASR['language'])
        self.text = text.strip()
        self.chunks += 1
        self.samples = len(pcm)
        return self.text

async def generate(messages):
    payload = dict(model=PROFILE['model'],messages=[dict(role='system',content=PROMPT)]+messages,
                   temperature=PROFILE['temperature'],max_tokens=PROFILE['max_tokens'],
                   chat_template_kwargs={'enable_thinking':False},stream=True)
    async with aiohttp.ClientSession(trust_env=False,timeout=aiohttp.ClientTimeout(total=45)) as http:
        async with http.post('http://127.0.0.1:18390/v1/chat/completions',
                headers={'Authorization':'Bearer '+LLM_KEY},json=payload) as resp:
            resp.raise_for_status()
            async for line in resp.content:
                if not line.startswith(b'data: '):continue
                data = line[6:].strip()
                if data == b'[DONE]':break
                choices = json.loads(data)['choices']
                if choices and (delta:=choices[0]['delta'].get('content')):
                    yield delta

async def synthesize(parts,emit):
    async with aiohttp.ClientSession(trust_env=False) as http:
        async with http.ws_connect(TTS['base_url']+'/stream',heartbeat=20) as ws:
            async def sender():
                while (s:=await parts.get()) is not None:
                    await ws.send_json({'type':'text','text':s})
                await ws.send_json({'type':'end'})
            worker = asyncio.create_task(sender())
            try:
                async for msg in ws:
                    if msg.type==aiohttp.WSMsgType.BINARY:
                        await emit(msg.data)
                    elif msg.type==aiohttp.WSMsgType.TEXT:
                        info = msg.json()
                        if info['type']=='done':return
                        if info['type']=='error':raise RuntimeError('synthesis failed')
                    else:break
                raise RuntimeError('synthesis disconnected')
            finally:
                worker.cancel()
                await asyncio.gather(worker,return_exceptions=True)
                if not ws.closed:
                    with contextlib.suppress(Exception):await ws.send_json({'type':'cancel'})

class Session:
    def __init__(self,socket):
        self.ws = socket
        self.history = []
        self.turn = self.end = self.partial = self.stream = None
        self.speech = None
        self.detector = vad()
        self.raw = bytearray()
        self.base = 0
        self.off = self.start = self.next = 0
        self.in_speech = False
        self.announced = False
        self.gate = TurnGate()
        self.pending = []
        self.segment = None

    async def send(self,event,**payload):
        await self.ws.send(json.dumps(dict(type=event,event_id=uid('evt'),**payload),ensure_ascii=False))

    async def cancel(self):
        if self.turn:
            self.turn.cancel()
            await asyncio.gather(self.turn,return_exceptions=True)
            self.turn = None

    async def reply(self,options):
        started = time.monotonic()
        response = dict(id=uid('resp'),status='in_progress',metadata=options.get('metadata') or {},output=[])
        item = dict(id=uid('msg'),type='message',role='assistant',content=[])
        ref = dict(response_id=response['id'],item_id=item['id'],output_index=0,content_index=0)
        parts=asyncio.Queue()
        text=''
        first=None
        first_text=None
        async def emit(pcm):
            nonlocal first
            if first is None:
                first=time.monotonic()-started
                if first_text is not None:
                    print('first_audio llm_ms=%d text_to_pcm_ms=%d total_ms=%d'%(
                          first_text*1000,(first-first_text)*1000,first*1000))
            for i in range(0,len(pcm),4800):
                await self.send('response.output_audio.delta',**ref,
                                delta=base64.b64encode(pcm[i:i+4800]).decode())
        voice=None
        try:
            await self.send('response.created',response=response)
            await self.send('response.output_item.added',response_id=response['id'],output_index=0,item=item)
            voice=asyncio.create_task(synthesize(parts,emit))
            async for delta in generate(self.history[-14:]):
                if first_text is None:first_text=time.monotonic()-started
                text+=delta
                await self.send('response.output_audio_transcript.delta',**ref,delta=delta)
                parts.put_nowait(delta)
                if voice.done():await voice
            parts.put_nowait(None)
            await asyncio.wait_for(voice,60)
            if not text.strip() or first is None:raise RuntimeError('empty speech')
            await self.send('response.output_audio.done',**ref)
            await self.send('response.output_audio_transcript.done',**ref,transcript=text)
            item['content']=[dict(type='output_audio',transcript=text)]
            await self.send('response.output_item.done',response_id=response['id'],output_index=0,item=item)
            self.history.append(dict(role='assistant',content=text))
            response.update(status='completed',output=[item])
            print('answer first_pcm_s=%.2f total_s=%.2f'%(first,time.monotonic()-started))
        except asyncio.CancelledError:
            response.update(status='cancelled')
        except ConnectionClosed:return
        except Exception as exc:
            print('answer failed',type(exc).__name__)
            response.update(status='failed')
            await self.send('error',error={'message':'本地语音服务暂不可用'})
        finally:
            if voice:
                voice.cancel()
                await asyncio.gather(voice,return_exceptions=True)
        with contextlib.suppress(ConnectionClosed):await self.send('response.done',response=response)

    async def announce(self):
        await self.cancel()
        self.announced=True
        await self.send('input_audio_buffer.speech_started',item_id=self.speech,
                        audio_start_ms=self.start//16,providerHandlesInterruption=True)

    def stop_endpoint(self):
        if self.end:
            self.end.cancel()
            self.end=None

    def samples(self, start, stop):
        # VAD returns absolute sample positions even after the raw buffer rolls.
        return bytes(self.raw[2*max(0,start-self.base):2*(stop-self.base)])

    def queue_final(self,last):
        # Match Rax's segment gate: each acoustic segment gets an independent
        # cumulative decoder. A resumed phrase cancels only the endpoint timer.
        pcm = self.samples(self.start,last)
        self.gate.stop(self.segment,last/16000)
        job=asyncio.get_running_loop().run_in_executor(RECOG,self.stream.decode,pcm)
        job.add_done_callback(lambda task: None if task.cancelled() else task.exception())
        self.pending.append((self.segment,self.stream,job))

    async def settle(self,delay,last):
        await asyncio.sleep(delay)

    async def finalize(self,mid,last):
        loop=asyncio.get_running_loop()
        before=time.monotonic()
        tail=self.samples(self.off-128000,self.off)
        try:
            try:
                score=await asyncio.wait_for(loop.run_in_executor(EOT,smart.predict,tail),TURN['timeout_s'])
            except Exception:
                score=1.
                print('smart-turn fallback')
            delay=TURN['min_delay_s'] if score>=TURN['threshold'] else TURN['max_delay_s']
            # Wait for both acoustic endpointing and the newest final transcript.
            jobs=[asyncio.shield(t) for _,_,t in self.pending]
            await asyncio.wait_for(asyncio.gather(*jobs),ASR['turn_final_timeout_s'])
            decoded=time.monotonic()
            # The headset transport has no LiveKit turn controller. Keep one
            # explicit settling window after the ASR final, and let a new onset
            # cancel it before emitting the user turn to the gateway.
            left=max(TURN['min_delay_s'],delay-(self.off-last)/16000)
            await self.settle(left,last)
            # The first 120 ms of a resumed phrase have not triggered VAD yet.
            # Only extend a short endpoint once, on recent non-silent samples.
            if delay==TURN['min_delay_s']:
                onset=np.frombuffer(self.samples(self.off-2560,self.off),'<i2')
                if len(onset) and np.max(np.abs(onset.astype('i4')))>400:
                    await asyncio.sleep(PROFILE['min_speech_s']+0.08)
            if self.speech!=mid or self.in_speech:return
            for key,stream,job in self.pending:
                self.gate.complete(key,job.result())
                stream.closed=True
            ready=self.gate.take_ready()
            if not ready:raise RuntimeError('unresolved speech segments')
            text=ready['text']
            print('endpoint recognition_and_turn_ms=%d wait_ms=%d'%(
                  (decoded-before)*1000,(time.monotonic()-decoded)*1000))
            print('turn score=%.3f segments=%d chunks=%d finalize_s=%.2f'%(
                score,len(self.pending),sum(st.chunks for _,st,_ in self.pending),time.monotonic()-before))
            self.pending.clear()
            self.stream=None
            self.speech=None
            self.end=None
            self.announced=False
            await self.send('input_audio_buffer.speech_stopped',item_id=mid,audio_end_ms=last//16,
                            reason='silence' if text else 'turn_invalid')
            if not text:return
            await self.send('input_audio_buffer.committed',item_id=mid)
            await self.send('conversation.item.input_audio_transcription.completed',item_id=mid,
                            transcript=text,content_index=0)
            self.history.append(dict(role='user',content=text))
            self.turn=asyncio.create_task(self.reply({}))
        except ConnectionClosed:pass
        except Exception as exc:
            print('finalize failed',type(exc).__name__)
            with contextlib.suppress(ConnectionClosed):await self.send('error',error={'message':'识别失败'})

    async def audio(self,encoded):
        # Keep eight seconds for endpointing plus any live utterance. Pending
        # decodes already hold their own immutable copies. Trim once per second.
        keep=self.off-128000
        if self.in_speech:keep=min(keep,self.start)
        if keep-self.base>=16000:
            del self.raw[:2*(keep-self.base)]
            self.base=keep
        self.raw.extend(base64.b64decode(encoded,validate=True))
        if len(self.raw)>4000000:raise ValueError('audio limit')
        stride=16000*PROFILE['chunk_s']
        while self.off-self.base+512<=len(self.raw)//2:
            frame=np.frombuffer(self.raw,'<i2',count=512,offset=2*(self.off-self.base)).astype('float32')/32768
            self.detector.accept_waveform(frame)
            self.off+=512
            if self.detector.is_speech_detected():
                if not self.in_speech:
                    self.stop_endpoint()
                    self.in_speech=True
                    if self.speech is None:
                        self.speech=uid('msg')
                        self.announce_at=self.off+int(16000*(PROFILE['interrupt_s']-PROFILE['min_speech_s']))
                    self.start=max(0,self.off-7200)
                    self.stream=Stream()
                    self.segment=uid('seg')
                    self.gate.start(self.segment)
                    self.next=self.start+stride
                if not self.announced and self.off>=self.announce_at:await self.announce()
                if self.off>=self.next:
                    if self.partial is None or self.partial.done():
                        self.partial=asyncio.get_running_loop().run_in_executor(
                            RECOG,self.stream.decode,self.samples(self.start,self.next))
                        self.partial.add_done_callback(lambda job: None if job.cancelled() else job.exception())
                    self.next+=stride
            while not self.detector.empty():
                segment=self.detector.front
                last=min(self.off,segment.start+len(segment.samples)+1600)
                self.detector.pop()
                self.in_speech=False
                if self.speech:
                    if not self.announced:await self.announce()
                    self.stop_endpoint()
                    self.queue_final(last)
                    self.end=asyncio.create_task(self.finalize(self.speech,last))

    async def run(self):
        await self.send('session.created',session=dict(id=uid('sess'),type='realtime',model='default'))
        try:
            async for raw in self.ws:
                event=json.loads(raw)
                if event['type']=='input_audio_buffer.append':await self.audio(event['audio'])
                elif event['type']=='response.cancel':await self.cancel()
                elif event['type']=='input_audio_buffer.clear':
                    self.stop_endpoint()
                    if self.stream:self.stream.closed=True
                    self.detector=vad()
                    self.gate=TurnGate()
                    self.pending.clear()
                    self.base=self.off=0
                    self.raw.clear()
                    self.stream=self.speech=None
                    self.in_speech=self.announced=False
        finally:
            self.stop_endpoint()
            if self.stream:self.stream.closed=True
            await self.cancel()

def authorize(conn,req):
    if req.path!='/v1/realtime' or not hmac.compare_digest(req.headers.get('Authorization',''), 'Bearer '+TOKEN):
        return conn.respond(HTTPStatus.UNAUTHORIZED,'Unauthorized')

async def handle(socket):
    await Session(socket).run()

async def main():
    global asr,smart
    torch.set_num_threads(4)
    smart=Engine()
    asr=Qwen3ASRModel.from_pretrained(str(ROOT.parent/'rv301-qwa/weights'),dtype=torch.bfloat16,
        device_map='cuda:0',attn_implementation='sdpa',max_inference_batch_size=1,max_new_tokens=256,local_files_only=True)
    Stream().decode(bytes(32000))
    async with serve(handle,'127.0.0.1',18777,process_request=authorize,compression=None,max_size=2**20):
        print('Rax voice ready')
        await asyncio.Future()

if __name__=='__main__':asyncio.run(main())
