# Lingxi voice for RV301

English | [中文](README_ZH.md)

Lingxi is a downstream [Qwen Audio](../../README.md) application. It includes an AIUI page for Rokid RV301, a paired host service, a browser lab and adapters for self-hosted speech. The main application runs independently of the glasses toolchain.

## Core capabilities

- Tap once to listen. Say “打开第三个会话”, “上一页”, “回退” or ask about progress. Leaving full screen stops capture.
- Dictate a task, check the full draft and destination, then say “发送” in a separate turn. Real Codex tasks can change files. Creation and renaming are simulated in the lab only.
- With a personal MemoraX deployment, look up memories and preview changes before a separate save or delete confirmation. Each lab connection has its own simulated sessions and mock memory.

## Architecture and boundaries

The [paired host](desk/start.mjs) imports the native session service and the web session title helper from qwen-audio-agent/native-codex-sessions. [Interaction](desk/interaction.mjs) asks local Qwen to select an operation. The [memory adapter](desk/memory.mjs) uses qwen-audio-agent/agent-memory and qwen-audio-agent/turn-transcripts for provider access, confirmation and final transcripts. Model proposals cannot submit a Codex draft or confirm a memory change. Separate gateway and glasses processes leave the phone audio connection available.

## Quick start

Run from the repository root on Linux with Node.js 22.22.2 and npm 10. No hardware or credentials are required for these tests.

```sh
npm ci
npm ci --prefix examples/lingxi --ignore-scripts
npm run test:lingxi
```

For an existing self-hosted speech installation, run the following from this directory. Start the Qwen chat, recognition and synthesis processes first. Supply run/llm.key, run/desk/ears9.sock and the five WAV samples in run/lab. With sherpa-onnx, NumPy and Kokoro weights, python desk/lab/samples.py generates the samples.

```sh
node desk/lab/server.mjs --invite
npm run lab
```

Open http://127.0.0.1:18780/ with # and the private invite appended. Type “打开 mem2” to see a simulated conversation. Click “开始收音” and say “记住门卡在书包里”, “确认保存”, then “门卡在哪”. Ctrl+C stops the lab. The operator manages the speech processes separately.

## Configuration and data

- The operator provides local chat on port 18390, MOSS synthesis on port 18412 and the [Python recognizer](desk/live_ears.py) on a Unix socket. Supply model weights, runtime libraries, reference audio and credentials separately.
- LINGXI_LAB_ORIGIN and LINGXI_LAB_PORT default to http://127.0.0.1:18780. Remote capture requires a trusted HTTPS context. Diagnostics require a separate upload confirmation. Optional audio retention is limited to 60 seconds. Uploaded lab reports expire after 24 hours.
- For hardware, run npm run desk. Set LINGXI_DESK_ENDPOINT to a protected WebSocket endpoint reachable from the glasses. It defaults to ws://127.0.0.1:18779/desk. The listener binds to loopback and honors LINGXI_DESK_PORT. Set QWEN_AUDIO_CODEX_SOCKET and QWEN_AUDIO_CODEX_PANE_SOCKET to trusted host sockets. Defaults are codex.sock and panes.sock in the parent directory.
- After the service generates run/desk/invite.js, run npm run build:glasses. LINGXI_INVITE_FILE can point to an alternate service-generated invite. Install dist/Lingxi.aix privately and read the one-time code in run/desk/live/pin when prompted. Keep invitations, keys, device records and builds private. Preserve run/desk across upgrades.
- AGENT_MEMORY_PROVIDER defaults to off. Inject the same [environment settings](.env.example) into the gateway and paired host for the same personal owner, protocol and existing MemoraX service. The glasses require explicit confirmation and distinguish acceptance from completion. Deletion support varies by server. Turn the provider off and restart to disconnect. MemoraX manages stored records.
- When multiple personal gateways share a MemoraX project, assign a stable `MEMORAX_NAMESPACE` per deployment using 1–48 ASCII letters, digits or hyphens. Keep it identical on the gateway and paired host, including during key rotation. Leaving it empty keeps the original owner ID. Changing it switches memory scopes without migrating old data.
- Use HTTPS. Set `MEMORAX_TLS_SERVERNAME` only for a virtual host behind a TLS gateway at its immediate parent domain. For example, use `gateway.example.org` for `https://voice.gateway.example.org`. The client verifies the gateway certificate, preserves the HTTP host and rejects redirects.
- Keep `AGENT_MEMORY_AUTO_INGEST=false` to disable automatic conversation writes. Preference loading, memory questions and task context preparation may still send queries to the provider.

## Validation and limitations

Tests cover simulated terminals, reconnects, expired approvals, isolation, receipts and the HTTP contract. The lab regression button sends five samples through speech recognition. Reconnecting clears simulation data. These checks do not validate production MemoraX persistence, hardware capture or real project execution.

## Replacement and extension

The [local planner](desk/guide.mjs), [speech protocol](desk/live_ears.py) and [fixtures](desk/lab/fixture.mjs) belong to this example. Changing models can require protocol changes. The framework configures shared memory providers. Stop the lab and paired host to run the main application alone.

## Authors and acknowledgements

Maintained by contributors to the [memorax-agent Qwen Audio fork](https://github.com/memorax-agent/qwen-audio-agent). Thanks to [Qwen Audio](https://github.com/QwenAudio/qwen-audio-agent), [TweetNaCl.js](https://github.com/dchest/tweetnacl-js) and [Qwen3-ASR](https://github.com/QwenLM/Qwen3-ASR).
