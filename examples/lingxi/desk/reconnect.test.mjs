// Run beside the deployed link.js module, using isolated keys and simulated audio.
import test from 'node:test'
import {once,EventEmitter} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {randomBytes} from 'node:crypto'
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import WebSocket from 'ws'
import {startDesk} from './service.mjs'
import {Pairing} from './pair.mjs'
import {initiate} from '../link.js'

test('only the paired installation can reclaim a stalled audio connection',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lingxi-retry-'))
  const device='a'.repeat(64)
  new Pairing(dir).bind(device)
  const server=startDesk({dir,port:0,endpoint:'unused',api:{async list(){return []}},createEars(){
    const ears=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send(){},terminate(){}})
    queueMicrotask(()=>ears.emit('open'))
    return ears
  }})
  const sockets=[]
  t.after(()=>{for(const socket of sockets)socket.terminate();server.close();rmSync(dir,{recursive:true,force:true})})
  await once(server,'listening')
  const {ticket,pin}=JSON.parse(readFileSync(join(dir,'invite.js'),'utf8').split('=')[1])
  function connect(id){
    return new Promise((resolve,reject)=>{
      const socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/desk')
      sockets.push(socket)
      let wire
      socket.on('error',reject)
      socket.on('message',raw=>{
        if(!wire){
          const init=initiate(raw,pin,ticket,randomBytes)
          wire=init.wire
          return socket.send(init.hello)
        }
        const packet=JSON.parse(Buffer.from(wire.open(raw)).toString())
        if(packet.type==='identify')return socket.send(wire.wrap(Buffer.from(JSON.stringify({type:'install',id,version:7}))))
        if(packet.type==='view')return socket.send(wire.wrap(Buffer.from([0,0,0])))
        if(packet.type==='beat')return resolve('live')
        if(packet.type==='exit')return resolve(packet.code)
      })
    })
  }
  assert.equal(await connect(device),'live')
  assert.equal(await connect(device),'busy')
  await delay(3700)
  assert.equal(await connect('b'.repeat(64)),'busy')
  assert.equal(await connect(device),'live')
  assert.equal(await connect(device),'busy')
})
