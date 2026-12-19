const el=(tag,cls,text='')=>{
  const x=document.createElement(tag)
  x.className=cls
  x.textContent=text
  return x
}
export function mount(glass,command){
  const stage=glass.parentElement
  const fit=()=>glass.style.transform='scale('+Math.min(stage.clientWidth/480,stage.clientHeight/352)+')'
  new ResizeObserver(fit).observe(stage)
  fit()
  const top=el('div','gHead'),body=el('div','gBody'),bottom=el('div','gBottom')
  glass.append(top,body,bottom)
  let identity=''
  return v=>{
    top.replaceChildren(el('b','terminal','>_'),el('b','gTitle',v.title||'灵犀'),el('span','badge',v.badge),
      el('span','clock',v.clock||new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai'})))
    // Keep focus intact during interim transcripts.
    const current=JSON.stringify([v.entries,v.context,v.lines,v.draft,v.line1,v.line2,v.title,v.badge])
    if(current!==identity){
      identity=current
      body.replaceChildren()
      body.className='gBody '+(v.listMode?'gList':v.chatMode||v.draftMode?'gChat':'gPlain')
      if(v.listMode){
        for(const e of v.entries){
          const b=el('button','gRow')
          for(const k of ['num','name','sub','state','when'])b.append(el('span',k+' '+(k==='state'?e.tone:''),e[k]))
          b.onclick=()=>command('打开第'+e.num+'个')
          body.append(b)
        }
      }else if(v.chatMode||v.draftMode){
        for(const l of v.context||v.lines||[])body.append(el('div','gLine '+l.style,l.text))
        if(v.draftMode){
          const box=el('div','draft'),strip=el('div','strip')
          strip.append(el('span','','发给 '+v.title),el('span','',v.counter))
          box.append(strip)
          for(const line of v.draft)box.append(el('div','draftLine',line))
          body.append(box)
        }
      }else for(let i=1;i<=9;i++)if(v['line'+i])body.append(el('div','',v['line'+i]))
    }
    bottom.className='gBottom'+(v.composing?' composing':'')
    bottom.replaceChildren(el('span','gInput',(v.composing?'听写  ':'')+(v.field||v.action||'')),
      el('span','gAssist',v.assist),el('b','gKey',v.draftMode&&!v.composing?'↑ 发送':v.icon||'>'))
  }
}
