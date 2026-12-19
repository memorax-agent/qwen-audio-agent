// Browser integration test. Reads only the simulated lab invite from stdin.
// The invitation, raw audio and session text must not appear in CI logs.
const {chromium}=require('playwright')
const fs=require('node:fs')
const assert=require('node:assert/strict')
const key=fs.readFileSync(0,'utf8').trim()
assert.ok(/^[a-zA-Z0-9_-]{86}$/.test(key),'Pass a private web lab invitation on stdin')

async function run(){
  const browser=await chromium.launch({args:['--no-proxy-server','--disable-dev-shm-usage']})
  try{
    const page=await browser.newPage({viewport:{width:393,height:842},acceptDownloads:true})
    const $=id=>page.locator('#'+id)
    const errors=[]
    page.on('pageerror',e=>errors.push(e.name))
    await page.goto((process.env.LINGXI_LAB_ORIGIN||'http://127.0.0.1:18780')+'/#'+key,{timeout:15000})
    await page.locator('#connect.ok').waitFor({timeout:14000})
    assert.ok(!page.url().includes(key))
    assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth),true)
    await $('run').click()
    await page.locator('#report .reportHead').filter({hasText:/已完成|已中止/}).waitFor({timeout:60000})
    assert.equal(await page.locator('#report .case .good').count(),5,'Unexpected end-to-end action')
    await $('mark').click()
    await page.locator('#content textarea').fill('自动回归')
    await $('ok').click()
    await $('logs').click()
    await $('issues').click()
    assert.equal(await page.locator('#rows .record').count(),1)
    const [file]=await Promise.all([page.waitForEvent('download'),$('export').click()])
    const data=fs.readFileSync(await file.path(),'utf8')
    assert.ok(!data.includes(key))
    const {turns}=JSON.parse(data)
    assert.equal(turns.length,5)
    assert.ok(turns.every(r=>r.source==='sample'&&r.passed&&r.text&&!r.audioData))
    assert.equal(turns.at(-1).issue.note,'自动回归')
    assert.deepEqual(errors,[])
    console.log('5/5 voice actions passed. Mobile layout, annotations and export passed.')
  }finally{await browser.close()}
}
run().catch(e=>{console.error(e.name,String(e.message).replaceAll(key,'[redacted]'));process.exitCode=1})
