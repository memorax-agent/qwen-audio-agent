const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const values=new Uint8Array(128)
for(let i=0;i<64;i++)values[chars.charCodeAt(i)]=i
export function decode(s){
  if(s.length%4!==0||s.length>150000)throw Error('audio size')
  const bytes=new Uint8Array(s.length/4*3-(s.endsWith('==')?2:s.endsWith('=')?1:0))
  for(let i=0,j=0;i<s.length;i+=4){
    const n=values[s.charCodeAt(i)]<<18|values[s.charCodeAt(i+1)]<<12|values[s.charCodeAt(i+2)]<<6|values[s.charCodeAt(i+3)]
    bytes[j++]=n>>>16;bytes[j++]=n>>>8;bytes[j++]=n
  }
  return bytes
}
