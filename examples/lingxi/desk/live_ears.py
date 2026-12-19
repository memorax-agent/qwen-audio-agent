"""Continuous ASR, explicit chat and cancellable read-only speech synthesis."""
import asyncio
import base64
import json
import os
import re
import sys
from websockets.asyncio.server import unix_serve
from ears import Dictation
import runtime as r

class ComposingDictation(Dictation):
    """Show cumulative text without entering recognition hypotheses into the command path."""
    preview = ''
    names = ''
    suggestion = ''

    def set_names(self, names):
        # Only short tmux identifiers from this paired connection, never titles,
        # paths, instructions or conversation content.
        valid = [n for n in names[:24] if isinstance(n, str) and
                 re.fullmatch(r'[a-zA-Z0-9_\-\u4e00-\u9fff]{1,32}', n)]
        self.names = '、'.join(valid)

    def queue_final(self, last):
        if not self.pending:
            self.phrase_start = self.start
        super().queue_final(last)

    async def settle(self, delay, last):
        # A second, independent decode may suggest a name. Keep the original
        # transcript and run inside the existing pause for continued speech.
        self.suggestion = ''
        text = ''.join(job.result() for _, _, job in self.pending).strip()
        if (not self.names or self.phrase_start < self.base or last-self.phrase_start > 7*16000
                or not re.match(r'^(?:嗯|好|那|请|帮我|给我|麻烦你|我想|灵犀|[，,。！\s])*(?:看|查看|查找|找|打开|进入|切到|切换到|换到|显示|选择)',text)
                or re.search(r'输入|发送|确认|停止|中断|执行|改成|追加|批准',text)):
            return await super().settle(delay, last)
        loop = asyncio.get_running_loop()
        until = loop.time()+delay
        context = '查看 Codex 会话。可能的会话名：'+self.names+'。'
        audio = self.samples(self.phrase_start,last)
        try:
            job = loop.run_in_executor(r.RECOG,r.Stream().decode,audio,context)
            self.suggestion = await asyncio.wait_for(job, min(delay,0.45))
        except Exception:
            self.suggestion = ''
        await asyncio.sleep(max(0,until-loop.time()))

    async def send(self, event, **data):
        if event == 'input_audio_buffer.speech_started':
            self.preview = ''
            self.suggestion = ''
        if event == 'conversation.item.input_audio_transcription.completed' and self.suggestion:
            proposal,self.suggestion = self.suggestion,''
            return await self.ws.send('navigation:'+json.dumps([data['transcript'],proposal],ensure_ascii=False))
        if event == 'input_audio_buffer.speech_stopped' and data.get('reason') == 'turn_invalid':
            await self.ws.send('quiet')
        await super().send(event, **data)

    async def audio(self, encoded):
        await super().audio(encoded)
        if not self.announced or not self.speech:
            return
        streams = [st for _, st, _ in self.pending]
        if self.in_speech and self.stream and self.stream not in streams:
            streams.append(self.stream)
        text = ' '.join(st.text for st in streams if st.text).strip()[-240:]
        if text and text != self.preview:
            self.preview = text
            await self.ws.send('partial:' + text)

class Chat:
    reply = r.Session.reply
    cancel = r.Session.cancel

    def __init__(self, socket):
        self.ws = socket
        self.history = []
        self.turn = None
        self.serial = 0

    async def send(self, event, **data):
        if event == 'response.output_audio.delta':
            out = dict(audio=data['delta'])
        elif event == 'response.output_audio_transcript.done':
            out = dict(answer=data['transcript'])
        elif event == 'response.output_audio.done':
            out = dict(done=True)
        elif event == 'error':
            out = dict(unavailable=True)
        else:
            return
        await self.ws.send('chat:' + json.dumps(dict(out, serial=self.serial)))

    async def speak(self, text):
        # The desk has already produced a grounded answer. Do not feed the
        # question or the screen contents into free chat or its history.
        parts = asyncio.Queue()
        parts.put_nowait(text)
        parts.put_nowait(None)
        emitted = False
        async def emit(pcm):
            nonlocal emitted
            for offset in range(0, len(pcm), 4800):
                emitted = True
                await self.send('response.output_audio.delta',
                    delta=base64.b64encode(pcm[offset:offset+4800]).decode())
        try:
            await asyncio.wait_for(r.synthesize(parts, emit), 22)
            if not emitted:
                raise RuntimeError('empty speech')
            await self.send('response.output_audio.done')
        except asyncio.CancelledError:
            raise
        except Exception:
            await self.send('error')

    async def update(self, event):
        await self.cancel()
        self.serial = event['serial']
        if event['type'] == 'clear':
            self.history.clear()
        elif event['type'] == 'speak':
            self.turn = asyncio.create_task(self.speak(event['text'][:160]))
        elif event['type'] == 'chat':
            self.history = self.history[-12:]
            self.history.append(dict(role='user',content=event['text']))
            self.turn = asyncio.create_task(self.reply({}))

async def handle(socket):
    ears = ComposingDictation(socket) if '--composer' in sys.argv else Dictation(socket)
    chat = Chat(socket)
    try:
        async for raw in socket:
            event = json.loads(raw)
            if event['type'] == 'input_audio_buffer.append':
                await ears.audio(event['audio'])
            elif event['type'] == 'lab.progress' and type(event.get('frames')) is int:
                # This FIFO marker runs after the preceding frames have entered
                # the recognizer. It does not imply a final transcript.
                await socket.send('consumed:' + str(event['frames']))
            elif event['type'] == 'names' and isinstance(ears,ComposingDictation):
                ears.set_names(event['names'])
            elif event['type'] in ('clear','chat','interrupt','speak'):
                await chat.update(event)
    finally:
        ears.stop_endpoint()
        if ears.stream:
            ears.stream.closed = True
        await ears.cancel()
        await chat.cancel()

async def main():
    os.umask(0o077)
    composer = '--composer' in sys.argv
    if composer:
        # Keep four seconds of freely revisable audio before using a prefix.
        r.PROFILE.update(chunk_s=1, unfixed_chunk_num=4)
    r.torch.set_num_threads(4)
    r.smart = r.Engine()
    r.asr = r.Qwen3ASRModel.from_pretrained(str(r.ROOT.parent/'rv301-qwa/weights'),
        dtype=r.torch.bfloat16,device_map='cuda:0',attn_implementation='sdpa',
        max_inference_batch_size=1,max_new_tokens=256,local_files_only=True)
    r.Stream().decode(bytes(32000))
    name = 'ears9.sock' if composer else 'ears7.sock'
    async with unix_serve(handle, path=str(r.ROOT/'run/desk'/name),compression=None,max_size=40000):
        print('Lingxi continuous ASR ready')
        await asyncio.Future()

if __name__ == '__main__':
    asyncio.run(main())
