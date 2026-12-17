# 接入现有 Codex 会话

WebUI 和手机端的「Codex 会话」面板可以连接 Gateway 所在机器上已加载到共享
daemon 的 Codex 线程。不启动替代 ACP 进程，不修改原会话的模型、沙箱或授权策略，
原有 Codex ACP 后端仍可独立使用。

## 开启

在 Gateway 的 `config.env` 中配置本机 Unix socket 的绝对路径，然后重启 Gateway。

```dotenv
QWEN_AUDIO_CODEX_SOCKET=/home/you/.codex/app-server-control/app-server-control.sock
```

留空时默认关闭。Gateway 运行账户需要具备该 socket 的访问权限。仅
`QWEN_AUDIO_AGENT_PERSONAL_OWNER_ID` 指定的身份（默认 `user_personal`）可以访问，
其他已认证用户看不到此入口。

手机继续使用[已有配对流程](../operations/remote-access.zh.md)。底部切换 Qwen 和 Codex，
各自保留输入草稿。首次连接时若缺少实时模型配置，默认进入 Codex。进入 Codex 后会关闭麦克风，
返回 Qwen 需要手动打开。点击列表中的会话即可进入，点左上角返回，右上角菜单查看详情或断开。
返回列表不会停止任务。进入运行中的会话后约每 1.2 秒刷新一次，空闲时每 3 秒刷新，列表每 5 秒刷新。
上滑可浏览历史，点击顶部按钮加载更早记录。消息支持 Markdown，操作记录默认折叠，较长的输出或差异会截断。

### tmux 标签

同机默认读取当前用户的 tmux 窗格元数据。仅当工作目录和窗口标题唯一匹配时显示 tmux 名称。
没有匹配的线程仍会出现在「其他会话」。不会抓取屏幕或向 tmux 注入按键。
跨主机部署时，可在 Codex 主机上运行
`node server/src/backend/native-codex/pane-server.mjs /absolute/private/panes.sock`，
通过已有私有隧道分别转发该 socket 和 Codex daemon socket，在 Gateway 设置
`QWEN_AUDIO_CODEX_PANE_SOCKET` 为转发后的绝对路径。使用仅当前用户可访问的目录。
Gateway 不会自行创建 SSH 连接。命令通过已认证的 Gateway WebSocket 发送，
协商能力为 `codex.sessions`。手机不能指定 socket 路径。

## 操作与投递语义

- **连接**时，按真实 thread ID 订阅原会话，不根据窗口名或目录猜测操作目标。
- **发送到原会话**时，追加到原生队列，空闲时，仅启动排在队首且属于本 Gateway 的指令，
  不越过原终端提交的指令。
- **停止**时，移除本 Gateway 已确认入队的指令，并中断当前轮次，不删除原终端的队列条目。
- **断开连接**时，只解除订阅，不结束 Codex、不取消原任务，原生队列仍可能被终端执行。
- **授权**时，命令执行、文件修改请求必须点击「允许一次」或「拒绝」，其他请求需在原终端
  处理。语音模型不能代替用户批准。

投递记录以受限文件权限保存在 `<stateDirectory>/codex-native-receipts.json`。
提交回执丢失时标记为未确认，Gateway 重启后也不会自动重发。请先检查原会话，再决定
是否重新提交。启动队列结果未确认时，同样需要检查原生队列，不应盲目重试。
连接断开会清除订阅和旧授权请求。正在查看的页面会尝试重新订阅，不会自动重复发送。

## 当前边界

需要支持 `thread/loaded/list`、`thread/resume`、`thread/items/list`、`thread/queue/*`
及 `turn/interrupt` 的 Codex 共享 daemon。无法接入不支持该接口的独立进程。
本版支持文字指令，不包含附件或语音工具到现有线程的路由。
界面根据原生事件显示会话，不提供通用终端或逐字符屏幕镜像。

## 验证与回滚

单元测试覆盖身份隔离、排队顺序、取消、授权过期和回执丢失后重启去重。手机和 WebUI
共用面板及协议。这些测试不代表手机真机后台或音频行为已经验证。删除 socket 配置并
重启 Gateway 即可关闭，原 Codex 进程继续运行。
