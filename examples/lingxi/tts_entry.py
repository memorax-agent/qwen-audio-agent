"""Keep Rax inference intact, and prevent a new compilation during a user turn."""
import torch
from aiohttp import web
import moss_tts_server as moss

def enable_compiled_cache_only():
    torch.compiler.set_stance("eager_on_recompile")

async def bounded_warmup(app):
    lifespan = moss.lifespan(app)
    await anext(lifespan)
    try:
        while not app['ready']:
            await moss.asyncio.sleep(.1)
        await moss.asyncio.get_running_loop().run_in_executor(app['executor'],enable_compiled_cache_only)
        print("Rax TTS warmed and protected against in-call recompilation",flush=True)
        yield
    finally:
        await anext(lifespan,None)

app=web.Application()
app.cleanup_ctx.append(bounded_warmup)
app.router.add_get('/health',moss.health)
app.router.add_get('/stream',moss.stream)
web.run_app(app,host='127.0.0.1',port=18412,access_log=None)
