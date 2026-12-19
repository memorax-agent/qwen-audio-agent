import {createHash,timingSafeEqual,randomInt,randomBytes} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
const hash=v=>createHash('sha256').update(v).digest()
const same=(a,b)=>timingSafeEqual(hash(a),hash(b))
export function digits(text){
  const map={零:0,〇:0,一:1,幺:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9}
  return text.normalize('NFKC').replace(/^(?:配对码|配对|验证码|密码)(?:是)?/,'')
    .replace(/[\s.。，、,\-:：!！?？]/g,'').replace(/[零〇一幺二两三四五六七八九]/g,c=>map[c])
}
export class Pairing {
  constructor(path){
    this.path=path
    this.pin=join(path,'pin')
    this.bound=join(path,'device')
    this.failures=join(path,'attempts')
    if(!existsSync(this.pin)&&!existsSync(this.bound)){
      const value=Array.from({length:8},()=>randomInt(1,10)).join('')
      writeFileSync(this.pin,value,{mode:0o600,flag:'wx'})
    }
  }
  check(device,spoken){
    if(!/^[0-9a-f]{64}$/.test(device))return 'denied'
    const key=hash(device).toString('hex')
    if(existsSync(this.bound))return same(readFileSync(this.bound,'utf8'),key)?'ok':'denied'
    const n=existsSync(this.failures)?Number(readFileSync(this.failures,'utf8')):0
    if(!Number.isInteger(n)||n>=5)return 'locked'
    if(spoken===undefined)return 'pair'
    const code=digits(spoken)
    if(!same(code,readFileSync(this.pin,'utf8'))){
      writeFileSync(this.failures,String(n+1),{mode:0o600})
      return n===4?'locked':'retry'
    }
    return this.bind(device)
  }
  bind(device){
    if(!/^[0-9a-f]{64}$/.test(device)||existsSync(this.bound))return 'denied'
    writeFileSync(this.bound,hash(device).toString('hex'),{mode:0o600,flag:'wx'})
    if(existsSync(this.pin))unlinkSync(this.pin)
    return 'ok'
  }
}
export function secret(path){
  if(!existsSync(path))writeFileSync(path,randomBytes(32),{mode:0o600,flag:'wx'})
  const b=readFileSync(path)
  if(b.length!==32)throw Error('invalid key')
  return b
}
