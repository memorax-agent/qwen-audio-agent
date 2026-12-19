// Build a self-contained file for browsers that restrict getUserMedia on HTTP.
// The lab invite is added locally by the browser, never served as a public asset.
export function portablePage(assets,offline=true){
  const campus=new URL(process.env.LINGXI_LAB_ORIGIN||'http://127.0.0.1:18780')
  if(!['http:','https:'].includes(campus.protocol))throw Error('invalid lab origin')
  const socket=campus.origin.replace(/^http/,'ws')+'/voice'
  const src=path=>assets.get(path).body.toString('utf8')
  const module=path=>src(path).replace(/^import .*$/gm,'').replace(/^export default .*$/gm,'').replace(/^export /gm,'')
  const samples={}
  for(const [url,{body}] of assets){
    if(url.startsWith('/audio/'))samples[url.slice(7,-4)]=body.toString('base64')
  }
  const code=[
    'globalThis.labWorklet=URL.createObjectURL(new Blob(['+JSON.stringify(src('/capture.js'))+'],{type:"text/javascript"}));',
    offline?'globalThis.labFile={invite:"__LOCAL_INVITE__",endpoint:'+JSON.stringify(socket)+',':'',
    offline?'samples:'+JSON.stringify(samples)+'};':'',
    'const initiate=(()=>{',module('/nacl.js'),module('/link.js'),'return initiate})();',
    'const mount=(()=>{',module('/screen.js'),'return mount})();',
    'const {servePort,LinkedSocket}=(()=>{',module('/relay.js'),'return {servePort,LinkedSocket}})();',
    module('/progress.js'),
    module('/journal.js'),
    'const audio=(()=>{',module('/audio.js'),'return {enable,listen,silence,output,decode,clearAudio}})();',
    'globalThis.lingxiOrigin='+JSON.stringify(campus.origin)+';',
    module('/lab.js')
  ].join('\n')
  return Buffer.from(src('/').replace('<link rel="stylesheet" href="/style.css">',()=>'<style>'+src('/style.css')+'</style>')
    .replace('<script type="module" src="/lab.js"></script>',()=>'<script type="module">'+code.replaceAll('</script','<\\/script')+'</script>'))
}
