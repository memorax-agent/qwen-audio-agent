"""Create a repeatable corpus of synthetic utterances, with no user audio."""
from pathlib import Path
import wave
import os
import numpy as np
import sherpa_onnx as so

root=Path(os.environ.get('LINGXI_KOKORO_ROOT','../voice/models'))
k=root/'kokoro-int8-multi-lang-v1_1'
tts=so.OfflineTts(so.OfflineTtsConfig(model=so.OfflineTtsModelConfig(
    kokoro=so.OfflineTtsKokoroModelConfig(model=str(root.parent/'kokoro-v1_1-model.onnx'),
             voices=str(k/'voices.bin'),tokens=str(k/'tokens.txt'),data_dir=str(k/'espeak-ng-data'),
             lexicon=f'{k}/lexicon-us-en.txt,{k}/lexicon-zh.txt',lang='zh'),
             num_threads=4,provider='cpu'),
    rule_fsts=','.join(str(k/name) for name in ('date-zh.fst','number-zh.fst','phone-zh.fst')),
    max_num_sentences=1))
assert tts.sample_rate==24000
def make(text,speed=1.05):
    y=np.array(tts.generate(text,sid=46,speed=speed).samples)*32767
    y=np.interp(np.arange(0,len(y)-1,1.5),np.arange(len(y)),y)
    idx=np.flatnonzero(abs(y)>400)
    return y[idx[0]:idx[-1]+1]

where=Path('run/lab')
where.mkdir(mode=0o700,parents=True,exist_ok=True)
for name,text in [('name','看看 mem two 这个会话。'),('back','回退。'),
                  ('idle','看看空闲的第一个会话。'),('noise','我等一下去拿杯水。'),
                  ('unknown','打开 Zulu 九十九这个会话。')]:
    with wave.open(str(where/(name+'.wav')),'wb') as f:
        f.setparams((1,2,16000,0,'NONE',''))
        f.writeframes(np.clip(np.r_[np.zeros(6400),make(text,0.97),np.zeros(11200)],-32767,32767).astype('<i2').tobytes())

# This longer file stays outside the HTTP sample allowlist. Interrupt a long
# reading early, then check that listening still works after the interruption.
with wave.open(str(where/'duplex-check.wav'),'wb') as out:
    out.setparams((1,2,16000,0,'NONE',''))
    for text,gap in [('目前有几个会话正在运行？',3.6),('打开第三个会话。',2.2),
                     ('这个会话里面的测试，正确率是多少？',4.3),
                     ('帮我朗读一下这一页。',1.2),('回退。',2.3),
                     ('我等一下去拿杯水。',2.3),('有多少个空闲的会话？',4.4)]:
        samples=np.r_[np.zeros(3000),make(text,0.97),np.zeros(int(gap*16000))]
        out.writeframes(np.clip(samples,-32767,32767).astype('<i2').tobytes())
