"""Private dictation for Lingxi. Reuse the live ASR + endpointing, never start a chat."""
import asyncio
import os
from websockets.asyncio.server import unix_serve
import runtime as r

class Dictation(r.Session):
    async def reply(self, options):
        self.history.clear()

    async def send(self, event, **data):
        if event == 'input_audio_buffer.speech_started':
            await self.ws.send('start')
        elif event == 'conversation.item.input_audio_transcription.completed':
            await self.ws.send('text:' + data['transcript'])
        elif event == 'error':
            await self.ws.send('error')

async def handle(socket):
    await Dictation(socket).run()

async def main():
    os.umask(0o077)
    r.torch.set_num_threads(4)
    r.smart=r.Engine()
    r.asr=r.Qwen3ASRModel.from_pretrained(str(r.ROOT.parent/'rv301-qwa/weights'),
        dtype=r.torch.bfloat16,device_map='cuda:0',attn_implementation='sdpa',
        max_inference_batch_size=1,max_new_tokens=256,local_files_only=True)
    r.Stream().decode(bytes(32000))
    async with unix_serve(handle, path=str(r.ROOT/'run/desk/ears.sock'),compression=None,max_size=40000):
        print('Isolated Lingxi dictation ready')
        await asyncio.Future()
if __name__=='__main__':asyncio.run(main())
