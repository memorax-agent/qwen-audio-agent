# 灵犀语音 · RV301

[English](README.md) | 中文

灵犀是 [Qwen Audio](../../README_ZH.md) 的下游应用，包含乐奇 RV301 的 AIUI 页面、配对服务、浏览器测试台和自托管语音服务的接入代码。主应用无需安装眼镜工具链。

## 核心能力

- 轻触一次开始持续收音。说「打开第三个会话」「上一页」「回退」或直接问进度。退出全屏停止收音。
- 对已有 Codex 会话说任务，核对完整草稿和目标后另说「发送」。真实操作可能修改文件。新建、改名仅在测试台模拟。
- 配置个人 MemoraX 后可查询记忆、预览更改、单独确认保存或删除。测试台始终为每条连接创建独立模拟会话和模拟记忆。

## 架构边界

[配对入口](desk/start.mjs) 从 qwen-audio-agent/native-codex-sessions 取得原生会话服务和与网页共用的显示名称。[语音交互](desk/interaction.mjs) 调用本地 Qwen 选择操作。[记忆适配器](desk/memory.mjs) 通过 qwen-audio-agent/agent-memory 和 qwen-audio-agent/turn-transcripts 使用框架的记忆服务、确认规则和最终转写。模型无法直接提交 Codex 草稿或确认记忆写入。网关和眼镜使用独立进程，不争抢手机的音频连接。

## 快速开始

Linux、Node.js 22.22.2 和 npm 10。仓库根目录运行以下命令，无需设备和密钥。

```sh
npm ci
npm ci --prefix examples/lingxi --ignore-scripts
npm run test:lingxi
```

使用现有的自托管语音环境时，在本目录运行以下命令。需要已启动的 Qwen 对话服务、识别和语音合成进程。准备 run/llm.key、run/desk/ears9.sock 和 run/lab 下的五个 WAV 样本。可在装有 sherpa-onnx、NumPy 和 Kokoro 权重的环境运行 python desk/lab/samples.py 生成样本。

```sh
node desk/lab/server.mjs --invite
npm run lab
```

在本机浏览器打开 http://127.0.0.1:18780/ 并在地址末尾加 # 和上一步输出的私密邀请串。输入「打开 mem2」应显示模拟对话。点「开始收音」后可试说「记住门卡在书包里」「确认保存」「门卡在哪」。Ctrl+C 停止本进程。外部语音进程由部署者单独管理。

## 配置与数据

- 语音服务由部署者提供。默认使用本机 18390 的对话模型、18412 的 MOSS 合成和 [Python 识别进程](desk/live_ears.py) 的 Unix 套接字。模型、运行库、参考音频及访问凭据不随仓库分发。
- LINGXI_LAB_ORIGIN 和 LINGXI_LAB_PORT 默认对应 http://127.0.0.1:18780。远程收音需可信 HTTPS 环境。上传诊断需要单独确认。语音原音需先勾选保留，最多 60 秒。服务仅保留测试报告 24 小时。
- 真机使用 npm run desk。设置 LINGXI_DESK_ENDPOINT 为设备可达的受保护 WebSocket 地址，默认连接 ws://127.0.0.1:18779/desk。服务仅监听本机，端口可用 LINGXI_DESK_PORT 覆盖。QWEN_AUDIO_CODEX_SOCKET 和 QWEN_AUDIO_CODEX_PANE_SOCKET 指向宿主机的可信 Unix 套接字，默认值为父目录下的 codex.sock 和 panes.sock。
- 首次生成 run/desk/invite.js 后运行 npm run build:glasses。可设置 LINGXI_INVITE_FILE 使用另一份服务端生成的邀请。将 dist/Lingxi.aix 私下安装并按提示读出 run/desk/live/pin 内的一次性配对码。私钥、配对记录、邀请和打包产物均须保密。持久保留 run/desk 可以延续配对。
- 默认 AGENT_MEMORY_PROVIDER=off。为网关和配对服务同时注入 [环境配置](.env.example)，使用相同的个人账号、协议和已有 MemoraX 服务。只在明确确认后提交，后台受理和最终保存分别显示。服务端是否支持删除取决于部署版本。关闭开关并重启可停用接入，已保存的数据由 MemoraX 管理。
- 多套个人网关共用一个 MemoraX 项目时，为每套部署生成独立的 `MEMORAX_NAMESPACE`（1 到 48 个英文字母、数字或连字符）。手机网关和配对服务必须使用同一值，轮换密钥时也要保留。留空会沿用原始账号名，修改后会切换到另一组记忆。此前的数据不会自动迁移。
- 使用 HTTPS 地址。仅在服务方通过上一级域名的 TLS 网关托管虚拟主机时设置 `MEMORAX_TLS_SERVERNAME`。例如网关为 `gateway.example.org`，服务地址为 `https://voice.gateway.example.org`。客户端验证网关证书，保留原始 HTTP 主机名，拒绝重定向。
- 保持 `AGENT_MEMORY_AUTO_INGEST=false` 可关闭自动写入对话。网关仍可能为加载偏好、回答记忆问题或准备任务上下文而向服务发送查询。

## 验证与限制

单测覆盖模拟终端、重连、过期确认、账号隔离、回执和 HTTP 契约。测试台的一键回归通过真实识别链路执行五个样本。测试台重连后清空模拟数据。上述测试不能验证生产 MemoraX 的持久化、真机收音或实际项目操作。

## 替换扩展

[本地模型](desk/guide.mjs)、[语音协议](desk/live_ears.py) 和 [模拟数据](desk/lab/fixture.mjs) 属于示例。更换模型可能需要调整协议代码。共享记忆提供方在框架中配置。停止配对服务和测试台即可独立运行主应用。

## 作者与致谢

由 [memorax-agent 的 Qwen Audio 分支](https://github.com/memorax-agent/qwen-audio-agent) 贡献者维护。感谢 [Qwen Audio](https://github.com/QwenAudio/qwen-audio-agent)、[TweetNaCl.js](https://github.com/dchest/tweetnacl-js) 和 [Qwen3-ASR](https://github.com/QwenLM/Qwen3-ASR)。
