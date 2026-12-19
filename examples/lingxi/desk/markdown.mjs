// GFM → inert text for the glasses. Never render HTML or request linked content.
// Keep line boundaries until the display width is known. Dictation never passes
// through this adapter, so a command's punctuation and literal code stay intact.
import {fromMarkdown} from 'mdast-util-from-markdown'
import {gfmFromMarkdown} from 'mdast-util-gfm'
import {gfm} from 'micromark-extension-gfm'

const options={extensions:[gfm()],mdastExtensions:[gfmFromMarkdown()]}
const space=s=>s.replace(/[\t \r\n]+/g,' ').trim()
function inline(n){
  switch(n.type){
    case 'text':return n.value.replace(/\r?\n/g,' ')
    case 'inlineCode':return n.value
    case 'break':return '\n'
    case 'image':case 'imageReference':return '图片'+(n.alt?' · '+n.alt:'')
    case 'html':return /^<br\s*\/?\s*>$/i.test(n.value)?'\n':''
    case 'footnoteReference':return '〔'+n.label+'〕'
    case 'delete':return '（已删除：'+n.children.map(inline).join('')+'）'
    case 'link':{
      const caption=n.children.map(inline).join('')
      if(/^https?:\/\//i.test(caption)){
        try{return new URL(caption).hostname}catch{return '链接'}
      }
      return caption||'链接'
    }
    default:return (n.children||[]).map(inline).join('')
  }
}
function block(n,depth=0){
  if(depth>18)return []
  const children=n.children||[]
  const nested=()=>children.flatMap(c=>block(c,depth+1))
  switch(n.type){
    case 'root':case 'listItem':return nested()
    case 'heading':return ['【'+space(inline(n))+'】']
    case 'paragraph':return inline(n).split('\n').map(space)
    case 'blockquote':return nested().map(s=>'引用 · '+s)
    case 'thematicBreak':return ['— — —']
    case 'list':return children.flatMap((item,i)=>{
      const label=item.checked===true?'已完成 · ':item.checked===false?'待办 · ':
        n.ordered?((n.start??1)+i)+'. ':depth>1?'    - ':'- '
      return block(item,depth+1).map((s,j)=>j===0?label+s:s)
    })
    case 'code':return ['【代码'+(n.lang?' · '+n.lang:'')+'】',
      ...n.value.split(/\r?\n/).map(s=>'| '+s.replace(/\t/g,'  '))]
    case 'table':{
      const matrix=children.map(tr=>tr.children.map(c=>space(inline(c))||'—'))
      if(!matrix.length)return []
      const cols=matrix[0]
      if(matrix.every(r=>Array.from(r.join(' ｜ ')).length<=31))
        return matrix.map(r=>r.join(' ｜ '))
      return matrix.slice(1).flatMap((r,i)=>r.map((s,c)=>(c===0?(i+1)+'. ':'')+(cols[c]||'值')+'  '+s))
    }
    case 'html':return n.value.replace(/<[^>]*>/g,'').split('\n').map(space)
    case 'definition':return []
    case 'footnoteDefinition':return nested().map(s=>'〔'+n.label+'〕'+s)
    default:return [inline(n)]
  }
}
export function readable(text,limit=1800){
  const src=String(text||'').replace(/\r\n?/g,'\n').trim().slice(0,Math.max(4096,limit*3))
  let value=src
  if(/[\n*_~#\x60<>[\]\\|]/.test(src)||/^([-+]|\d+\.)\s/.test(src)||/https?:\/\//i.test(src)){
    try{value=block(fromMarkdown(src,options)).filter(Boolean).join('\n').trim()||'（没有可显示的文字）'}
    catch{value=src}
  }
  const chars=Array.from(value)
  return chars.length>limit?chars.slice(0,limit-1).join('')+'…':value
}
