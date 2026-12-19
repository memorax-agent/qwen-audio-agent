import {command} from './actions.mjs'

// The ASR hint list contains short terminal names only, no conversation data.
export function terminalNames(rows,index=0){
  const ordered=[...rows.slice(index,index+9),...rows]
  const names=new Set()
  for(const t of ordered){
    for(const p of t.panes||[]){
      if(typeof p.session==='string'&&/^[A-Za-z0-9_\-\u4e00-\u9fff]{1,32}$/.test(p.session))names.add(p.session)
      if(names.size===24)return [...names]
    }
  }
  return [...names]
}

const verbs=/^(?:嗯|好|好的|那|灵犀|请你|请|麻烦你|麻烦|能不能|能否|帮我|给我|让我|我想要|我想)*(?:看看|看一看|查看|看|查找|打开|进入|切换到|切到|换到|显示|选择|找找|找)(?:一下|下)?/
const ending=/(?:的)?(?:最近的?|最新的?)?(回复|回答|结果|提问|问题|进度|状态|详情|内容)$/
const type=/(?:这|那)?(?:个|条)?(?:的)?(?:会话|绘画|回话|会画|汇话|对话|sessions?)$/
const digit={zero:0,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,
  零:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9}
function key(s){
  return command(s.normalize('NFKC')).replace(/[《》「」“”‘’"'〈〉【】]/g,'')
}
function numbered(s){
  return s.replace(/([a-z])[-_]?(zero|one|two|three|four|five|six|seven|eight|nine|[零一二两三四五六七八九])$/,
    (_,stem,n)=>stem+digit[n]).replace(/[-_](?=\d+$)/,'')
}
export function sessionKey(name){return numbered(key(name))}
export function nameRequest(text){
  const s=key(text).replace(/(?:好吗|可以吗|吗|啊|呀|吧|啦|了|哦|呢)+$/,'')
  if(!verbs.test(s)||/输入|发送|确认|停止|中断|执行|改成|追加|批准/.test(s))return null
  const body=s.replace(verbs,'')
  const tail=body.match(ending)
  const target=body.replace(ending,'').replace(type,'').replace(/的$/,'')
  if(!target||!/^[-_a-z0-9\u4e00-\u9fff]{1,40}$/.test(target)||/^(?:第?[一二两三四五六七八九十零〇\d]+(?:号|条|个)?|当前|这个|那个|上一个|下一个|刚才|上一页|下一页)$/.test(target))return null
  const action=({回复:'reply',回答:'reply',结果:'reply',提问:'question',问题:'question',
    进度:'progress',状态:'progress',详情:'details'})[tail?.[1]]||'open'
  // Free-form descriptions containing a project name still belong to the
  // semantic reader ("看看 talk 现在跑得怎么样了").
  const latin=/[a-z]/.test(target)&&/^[-_a-z0-9零一二两三四五六七八九]+$/.test(target)
  return {target,action,latin,explicit:type.test(body.replace(ending,''))}
}

function matches(rows,target,terminalsOnly=false){
  const names=rows.map(t=>{
    const values=(t.panes||[]).map(p=>p.session)
    if(!terminalsOnly)values.push(t.display||t.name)
    return values.filter(Boolean).map(key)
  })
  const exact=names.flatMap((group,i)=>group.includes(target)?[i]:[])
  if(exact.length)return exact
  return names.flatMap((group,i)=>group.some(n=>numbered(n)===numbered(target))?[i]:[])
}

// Only the original verb supplies the action. The extra decode can contribute
// an existing name, never a command, a draft, a confirmation or a new index.
export function findSession(rows,request,suggestion){
  const direct=matches(rows,request.target)
  if(direct.length)return direct
  const other=suggestion&&nameRequest(suggestion)
  if(!other||(!request.latin&&!request.explicit)||(!other.latin&&!other.explicit))return []
  const originalNumber=numbered(request.target).match(/\d+$/)?.[0]
  if(originalNumber&&numbered(other.target).match(/\d+$/)?.[0]!==originalNumber)return []
  const candidates=matches(rows,other.target,true)
  if(!candidates.length)return []
  // A corrected name with a missing numeric suffix could point to a sibling.
  // Ask for a number if both the stem and numbered variants exist.
  if(!originalNumber&&!/\d$/.test(other.target)){
    const related=rows.flatMap((t,i)=>(t.panes||[]).some(p=>{
      const n=key(p.session||'')
      return n.startsWith(other.target)&&/^[-_]?\d+$/.test(n.slice(other.target.length))
    })?[i]:[])
    return [...new Set([...candidates,...related])]
  }
  return candidates
}
