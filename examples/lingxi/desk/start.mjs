import {resolve} from 'node:path'
import {readFileSync} from 'node:fs'
import {createVoiceMemory} from './memory.mjs'
import {createGuide} from './guide.mjs'
import {NativeCodexSessions,sessionTitle} from 'qwen-audio-agent/native-codex-sessions'
import {nativeAccess} from './native.mjs'
import {connectEars,startDesk} from './service.mjs'
process.umask(0o077)
const dir=resolve('run/desk')
const ownerId='rv301_paired_owner'
const service=new NativeCodexSessions({ownerId,socketPath:resolve(process.env.QWEN_AUDIO_CODEX_SOCKET||'../codex.sock'),
  paneSocket:resolve(process.env.QWEN_AUDIO_CODEX_PANE_SOCKET||'../panes.sock'),stateDirectory:dir})
const server=startDesk({dir,createMemory:()=>createVoiceMemory(),api:nativeAccess(service,ownerId,sessionTitle),port:Number(process.env.LINGXI_DESK_PORT||18779),
   guide:createGuide({key:readFileSync('run/llm.key','utf8').trim()}),
   endpoint:process.env.LINGXI_DESK_ENDPOINT||'ws://127.0.0.1:18779/desk',createEars:(live,version)=>connectEars(dir,live,version),
   trace:(...events)=>console.log('transport',...events)})
server.on('listening',()=>console.log('Lingxi private control ready'))
process.on('SIGTERM',()=>{service.close();server.close();process.exit()})
