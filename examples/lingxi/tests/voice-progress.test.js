import assert from 'node:assert/strict'
import test from 'node:test'
import {Receipts} from '../desk/lab/progress.js'
import {Tape} from '../desk/lab/journal.js'

test('a delayed acknowledgement is not a second failed utterance',()=>{
  const p=new Receipts()
  p.update({frames:0,consumed:0},0)
  const signal={last:400,end:10}
  for(let i=1;i<=160;i++)p.append(i*40)
  assert.equal(p.state(6400),'sending')
  assert.equal(p.settled(signal,6400),false)
  p.update({frames:160,consumed:9},6600)
  assert.equal(p.state(6600),'recognizing')
  assert.equal(p.settled(signal,6600),false)
  p.update({frames:160,consumed:24},6700)
  assert.equal(p.settled(signal,6700),false)
  p.update({frames:160,consumed:25},6800)
  assert.equal(p.settled(signal,6800),true)
  p.update({frames:160,consumed:160},6900)
  assert.equal(p.state(6900),'ok')
  assert.equal(p.times.size,0)
})

test('heartbeats cannot cover a frozen audio transport or stalled recognition',()=>{
  const p=new Receipts()
  p.update({frames:0,consumed:0},0)
  for(let i=0;i<210;i++)p.append(i*40)
  p.update({frames:0,consumed:0},8100)
  assert.equal(p.state(8100),'noAck')
  p.update({frames:210,consumed:0},8200)
  assert.equal(p.state(8200),'recognizing')
  p.update({frames:210,consumed:0},15000)
  assert.equal(p.state(16300),'asrStalled')
  p.update({frames:210,consumed:210},16400)
  assert.equal(p.state(16400),'ok')
})

test('an old or impossible receipt cannot move either watermark',()=>{
  const p=new Receipts()
  p.append(0);p.append(40)
  p.update({frames:3,consumed:3},60)
  assert.equal(p.covered(),0)
  p.update({frames:2,consumed:2},100)
  p.update({frames:1,consumed:1},120)
  assert.equal(p.received,2)
  assert.equal(p.covered(),2)
  p.append(120000)
  assert.equal(p.state(120100),'ok')
})

test('a growing backlog and a complete outage are distinct',()=>{
  const p=new Receipts()
  for(let i=0;i<420;i++){
    p.append(i*40)
    if(i%25===0)p.update({frames:i/25,consumed:i/25},i*40)
  }
  assert.equal(p.state(16800),'backlog')
})

test('opt-in audio buffer holds only the last minute and wipes on clear',()=>{
  const tape=new Tape()
  for(let i=0;i<1501;i++)tape.put(new Int16Array(640).fill(i))
  assert.equal(tape.bytes().length,60*32000)
  assert.equal(tape.frames[0][0],1)
  const frame=tape.frames.at(-1)
  tape.clear()
  assert.equal(frame[0],0)
  assert.equal(tape.bytes().length,0)
})

test('voice clips point into the opt-in recording across retention, gaps and reconnects',()=>{
  const tape=new Tape()
  const r={source:'voice',transport:{id:'one'},micStart:1,micEnd:4}
  for(let n=1;n<=1501;n++)tape.put(new Int16Array(640),'one',n)
  assert.deepEqual(tape.clip(r),{startMs:0,endMs:120,partial:true})
  tape.clear()
  assert.equal(tape.clip(r),undefined)
  for(const n of [1,2,3,4])tape.put(new Int16Array(640),'two',n)
  assert.equal(tape.clip(r),undefined)
  for(const n of [1,2,4])tape.put(new Int16Array(640),'one',n)
  assert.deepEqual(tape.clip(r),{startMs:160,endMs:240,partial:true})
  assert.deepEqual(tape.clip({...r,transport:{id:'two'}}),{startMs:0,endMs:160,partial:false})
  assert.equal(tape.clip({...r,source:'sample'}),undefined)
})
