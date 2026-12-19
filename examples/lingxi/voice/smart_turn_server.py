"""Loopback-only CPU inference; heavy feature dependencies stay out of the agent.

Preprocessing matches pipecat-ai/smart-turn: 16k mono, last 8s, left padding,
WhisperFeatureExtractor(do_normalize=True). Model identity is checked at startup.
"""
import asyncio
import concurrent.futures
import hashlib
import json
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
from aiohttp import web
from transformers import WhisperFeatureExtractor

ROOT = Path(__file__).resolve().parents[1]
CONFIG = json.loads((ROOT / 'voice/smart_turn_config.json').read_text())


class Engine:
    def __init__(self):
        path = ROOT / CONFIG['model_path']
        if hashlib.sha256(path.read_bytes()).hexdigest() != CONFIG['model_sha256']:
            raise ValueError('Smart Turn model checksum mismatch')
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = CONFIG['cpu_threads']
        opts.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(path), opts, providers=['CPUExecutionProvider'])
        self.features = WhisperFeatureExtractor(chunk_length=8)
        self.predict(bytes(32000))  # Real prewarm before readiness.

    def predict(self, raw):
        x = np.frombuffer(raw, dtype='<i2').astype(np.float32) / 32768
        x = x[-128000:]
        x = np.pad(x, (128000-len(x), 0))
        feats = self.features(x, sampling_rate=16000, return_tensors='np',
            padding='max_length', max_length=128000, truncation=True, do_normalize=True)
        result = self.session.run(None, {'input_features': feats.input_features.astype(np.float32)})
        p = float(result[0].reshape(-1)[0])
        if not np.isfinite(p) or not 0 <= p <= 1:
            raise ValueError('Invalid completion probability')
        return p


async def startup(app):
    app['pool'] = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix='smart-turn')
    app['engine'] = await asyncio.get_running_loop().run_in_executor(app['pool'], Engine)
    app['load'] = {'pending': 0}


async def health(request):
    return web.json_response({'ready': 'engine' in request.app,
        'model': 'smart-turn-v3.2-cpu', 'sha256': CONFIG['model_sha256'], 'device': 'cpu'})


async def predict(request):
    raw = await request.read()
    if not raw or len(raw) % 2 or len(raw) > 256000:
        raise web.HTTPBadRequest(text='Expected 1..128000 mono PCM16 samples at 16kHz')
    app = request.app
    if app['load']['pending'] >= 4:
        raise web.HTTPServiceUnavailable(text='Inference queue full')
    app['load']['pending'] += 1
    started = time.monotonic()
    try:
        p = await asyncio.get_running_loop().run_in_executor(app['pool'], app['engine'].predict, raw)
        return web.json_response({'probability': p, 'elapsed_s': time.monotonic()-started})
    finally:
        app['load']['pending'] -= 1


async def cleanup(app):
    app['pool'].shutdown(wait=True, cancel_futures=True)


if __name__ == '__main__':
    from urllib.parse import urlparse
    address = urlparse(CONFIG['url'])
    if address.hostname != '127.0.0.1':
        raise ValueError('Smart Turn service must bind loopback')
    app = web.Application(client_max_size=256000)
    app.add_routes([web.get('/health', health), web.post('/predict', predict)])
    app.on_startup.append(startup)
    app.on_cleanup.append(cleanup)
    web.run_app(app, host='127.0.0.1', port=address.port)
