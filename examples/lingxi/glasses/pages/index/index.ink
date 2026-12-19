<script def>
{
  "target":"_blank",
  "navigationBarTitleText":"灵犀语音",
  "description":"轻触一次开始连续聆听。直接说会话编号或聊天，退出全屏即停录。"
}
</script>

<script setup>
import {session} from '../../voice.js'
import {connectDesk} from '../../desk.js'

function clockText(){
  const minutes=(Math.floor(Date.now()/60000)+480)%1440
  return ('0'+Math.floor(minutes/60)).slice(-2)+':'+('0'+minutes%60).slice(-2)
}
const ready={terminal:'>_',title:'灵犀 / 09',badge:'待机',clock:clockText(),seconds:'',
  listMode:false,chatMode:false,draftMode:false,composing:false,
  entries:[],lines:[],context:[],draft:[],stamp:'',counter:'',icon:'>_',field:'',assist:'',
  plain:['打开 Codex 会话','轻触一次，松手就好','说会话编号，或说「打开」加会话名','说「退出灵犀」停止收音'],
  action:'轻触开始持续聆听'}
function project(next){
  const plain=[]
  for(let i=1;i<=9;i++)if(next['line'+i])plain.push(next['line'+i])
  return {...ready,...next,plain,clock:clockText()}
}

const connect=(event,control,fail)=>connectDesk(event,control,fail,9)
export default {
  data:{...ready},
  onShow(){
    this.visible=true
    if(this.watch!=null)clearInterval(this.watch)
    this.setData({clock:clockText()})
    this.watch=setInterval(()=>{if(this.visible)this.setData({clock:clockText()})},10000)
  },
  canInteract(){return this.visible&&this.fullscreen&&getApp().foreground},
  onKeyUp(e){
    if(!this.canInteract())return
    if(['ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(e.code)){
      if(e.preventDefault)e.preventDefault()
      return
    }
    if(['Enter','GlobalHook','Space'].includes(e.code)){
      if(e.preventDefault)e.preventDefault()
      this.start()
    }
  },
  start(){
    if(!this.canInteract()||this.retry)return
    const now=Date.now()
    if(this.lastTap&&now-this.lastTap<650)return
    this.lastTap=now
    if(this.callSession)return
    this.attempts=0
    this.connect()
  },
  connect(){
    if(!this.canInteract())return
    const app=getApp()
    if(app.callSession||this.callSession)return
    const run=session((next,done)=>{
      if(this.callSession!==run)return
      if(done){
        this.callSession=null
        if(app.callSession===run)app.callSession=null
        this.lastTap=Date.now()
        if(this.canInteract()&&['N1','N2','N3','N5','N7','S2','D4'].includes(next.badge)&&this.attempts<3){
          this.attempts++
          this.setData({...ready,title:'正在重连',badge:next.badge,line1:'暂时没连上，自动重试',
            line2:'请核对上一次投递状态',line3:'不会重发指令',action:'离开页面停止重试'})
          this.retry=setTimeout(()=>{this.retry=null;this.connect()},1200*this.attempts)
          return
        }
      }
      this.setData(project(next))
    },connect,{panel:true,continuous:true})
    this.callSession=app.callSession=run
    run.begin()
  },
  release(){
    clearTimeout(this.retry)
    this.retry=null
    const run=this.callSession
    if(!run)return
    this.callSession=null
    run.dispose()
    const app=getApp()
    if(app&&app.callSession===run)app.callSession=null
  },
  onTargetChanged(target){
    this.fullscreen=target==='_blank'
    if(!this.fullscreen){
      this.release()
      this.setData({...ready,action:'双击镜腿进入全屏'})
    }else if(!this.callSession&&!this.retry)this.setData({...ready,clock:clockText()})
  },
  onHide(){this.visible=false;if(this.watch!=null)clearInterval(this.watch);this.release();this.setData({...ready,clock:clockText()})},
  onUnload(){this.visible=false;if(this.watch!=null)clearInterval(this.watch);this.release()}
}
</script>

<page>
  <view class="screen" bindtap="start">
    <view class="head">
      <text class="terminal">{{terminal}}</text>
      <text class="title">{{title}}</text>
      <text class="badge">{{badge}}</text>
      <text class="clock">{{clock}}</text>
    </view>
    <view ink:if="{{listMode}}" class="list">
      <view class="entry" ink:for="{{entries}}">
        <text class="number">{{item.num}}</text>
        <text class="name">{{item.name}}</text>
        <text class="sub">{{item.sub}}</text>
        <text class="{{item.tone}}">{{item.state}}</text>
        <text class="time">{{item.when}}</text>
      </view>
    </view>
    <view ink:elif="{{draftMode}}" class="column">
      <text ink:for="{{context}}" class="{{item.style}}">{{item.text}}</text>
      <view class="space"></view>
      <view class="draft">
        <view class="strip">
          <text class="to">发给 {{title}}</text>
          <text class="counter">{{counter}}</text>
        </view>
        <text class="input" ink:for="{{draft}}">{{item}}</text>
      </view>
    </view>
    <view ink:elif="{{chatMode}}" class="column">
      <text ink:for="{{lines}}" class="{{item.style}}">{{item.text}}</text>
    </view>
    <view ink:else class="plain">
      <text class="info" ink:for="{{plain}}">{{item}}</text>
    </view>
    <view ink:if="{{composing}}" class="hearing">
      <text class="signal">听写</text>
      <text class="partial">{{field}}</text>
    </view>
    <view ink:else class="compose">
      <text class="field" ink:if="{{field}}">{{field}}</text>
      <text class="field" ink:else>{{action}}</text>
      <text class="assist" ink:if="{{assist}}">{{assist}}</text>
      <text class="confirm" ink:if="{{draftMode}}">↑ 发送</text>
      <text class="icon" ink:else>{{icon}}</text>
    </view>
  </view>
</page>
<style>
.screen{width:100%;height:100vh;background-color:#000000;color:#74ff93;display:flex;flex-direction:column;align-items:center;justify-content:center;}
.head{width:450px;height:35px;display:flex;flex-direction:row;align-items:center;border-bottom:1px solid #278541;}
.terminal{width:27px;height:22px;line-height:22px;border-radius:6px;background-color:#5df681;color:#000000;text-align:center;font-size:16px;font-weight:bold;}
.title{flex:1;font-size:17px;font-weight:bold;margin-left:9px;}
.badge{font-size:14px;color:#50eb75;margin-right:14px;}
.clock{font-size:15px;font-weight:bold;}
.list{width:450px;height:258px;display:flex;flex-direction:column;align-items:flex-start;}
.entry{width:450px;height:28px;border-bottom:1px solid #124723;display:flex;flex-direction:row;align-items:center;}
.number{width:26px;color:#4cda64;font-size:13px;}
.name{width:154px;font-size:15px;font-weight:bold;}
.sub{width:151px;font-size:13px;color:#43c966;}
.idle{width:62px;font-size:13px;color:#40bb62;text-align:right;}
.busy{width:62px;font-size:13px;font-weight:bold;text-align:right;}
.time{width:57px;text-align:right;font-size:13px;color:#53dc74;}
.column{width:450px;height:258px;display:flex;flex-direction:column;align-items:flex-start;padding-top:5px;}
.leftmeta{height:19px;line-height:19px;font-size:13px;font-weight:bold;color:#4dd26c;}
.rightmeta{width:450px;text-align:right;height:19px;line-height:19px;font-size:13px;font-weight:bold;color:#4dd26c;}
.mine{align-self:flex-end;text-align:right;padding-left:8px;padding-right:8px;background-color:#123e21;border-radius:5px;height:19px;line-height:19px;font-size:14px;}
.answer{height:19px;line-height:19px;font-size:14px;}
.space{flex:1;}
.draft{width:432px;margin-bottom:6px;border:1px solid #56eb74;border-radius:11px;padding:8px;display:flex;flex-direction:column;align-items:flex-start;background-color:#081f10;}
.strip{width:426px;height:23px;display:flex;flex-direction:row;align-items:center;justify-content:space-between;}
.to{font-size:13px;color:#4bd36c;font-weight:bold;}
.counter{font-size:13px;color:#4bd36c;}
.input{font-size:15px;line-height:20px;height:20px;}
.plain{width:450px;height:258px;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;}
.info{font-size:16px;line-height:26px;height:26px;}
.compose{width:448px;height:38px;display:flex;flex-direction:row;align-items:center;border:1px solid #30954a;border-radius:13px;}
.hearing{width:448px;height:38px;display:flex;flex-direction:row;align-items:center;border:1px solid #62ff85;border-radius:13px;background-color:#0b2715;}
.field{flex:1;font-size:14px;padding-left:11px;color:#57dd72;}
.assist{font-size:13px;color:#42c364;margin-right:10px;}
.icon{font-size:16px;width:28px;height:26px;line-height:26px;text-align:center;background-color:#56e679;color:#000000;font-weight:bold;border-radius:9px;margin-right:6px;}
.confirm{font-size:14px;width:94px;height:26px;line-height:26px;text-align:center;border-radius:9px;background-color:#62fe83;color:#000000;font-weight:bold;margin-right:6px;}
.signal{font-size:13px;font-weight:bold;margin-left:9px;margin-right:8px;color:#6eff8a;}
.partial{font-size:14px;}
</style>
