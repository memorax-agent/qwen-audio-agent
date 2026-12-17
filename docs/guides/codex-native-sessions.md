# Existing Codex sessions

The optional **Codex sessions** panel in WebUI and Mobile connects to Codex
threads already loaded in a shared daemon on the Gateway host. It does not
launch a replacement ACP process or change the thread's model, sandbox or
approval policy. The normal Codex ACP backend remains available independently.

## Enable

Set an absolute Unix socket path in the Gateway's `config.env` and restart the Gateway.

```dotenv
QWEN_AUDIO_CODEX_SOCKET=/home/you/.codex/app-server-control/app-server-control.sock
```

The feature is disabled when this setting is empty. The Gateway must run under
an account with access to that socket. Only the identity selected by
`QWEN_AUDIO_AGENT_PERSONAL_OWNER_ID` (default `user_personal`) can access the
host's native sessions. Other authenticated owners do not see the tab.

Connect Mobile using the existing [remote pairing flow](../operations/remote-access.md).
Switch between Qwen and Codex using the bottom tabs. Drafts stay in their own
workspace. Selecting Codex mutes the microphone. Turn it back on in Qwen when
needed. Tap a session to open it, use Back to return to the list, and open the
menu for details or to disconnect. The list refreshes every five seconds.
Open conversations refresh after about 1.2 seconds while active or three seconds
while idle. Scroll up for older messages. Expand tool rows to see commands,
output and file changes. Large outputs and diffs are truncated.

### tmux labels

The Gateway reads local tmux pane metadata and displays session labels for unique
title and working directory matches. Unmatched threads remain accessible under
Other sessions. No screen capture or keystroke injection is involved.
For separate hosts, run
`node server/src/backend/native-codex/pane-server.mjs /absolute/private/panes.sock`
on the Codex host. Forward its private socket and the daemon socket separately
through your existing private tunnel. Set `QWEN_AUDIO_CODEX_PANE_SOCKET` to the
forwarded absolute path on the Gateway. Use owner-only directories. The Gateway
does not create SSH connections. Clients use the authenticated Gateway WebSocket
with the negotiated `codex.sessions` capability and cannot supply socket paths.

## Controls and delivery

- **Connect** subscribes to the real thread ID. Display names never route commands.
- **Send to original session** adds text to the native queue. Idle sessions start
  the first queued entry only if it belongs to this Gateway. Terminal entries
  retain their FIFO position.
- **Stop** removes this Gateway's confirmed queued instructions and interrupts
  the current turn. It does not delete terminal-originated queue entries.
- **Disconnect** only removes the subscription. It does not kill Codex or cancel
  the original task. Queued native work may still execute in the terminal.
- Command/file approvals require an explicit **Allow once** or **Decline** click.
  Other requests must be handled in the original terminal. The voice model does
  not approve these requests.

Submission receipts are stored with restricted permissions in
`<stateDirectory>/codex-native-receipts.json`. A lost acknowledgement is marked
unconfirmed and is never automatically resent, including after Gateway restart.
Check the original session before creating a new submission. If queue start is
unconfirmed, inspect the native queue rather than blindly restarting it.
Disconnects clear subscriptions and stale approvals. The open conversation retries reads and reattaches without resending instructions.

## Boundaries

Requires a Codex build exposing shared-daemon `thread/loaded/list`, `thread/resume`,
`thread/items/list`, `thread/queue/*` and `turn/interrupt`. Independent processes
without this API cannot be attached. The panel supports text instructions.
It cannot route attachments or voice tools into these threads.
The panel renders native events from the shared daemon.

## Validation and rollback

Unit tests cover owner isolation, queue ordering, cancellation, approval expiry,
and durable deduplication after a lost acknowledgement. WebUI and Mobile share
the panel and protocol. For test commands and device checks, see the
[validation guide](codex-native-validation.md). To disable the panel, remove the
socket setting and restart the Gateway. Native Codex processes continue running.
