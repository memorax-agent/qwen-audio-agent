# Testing native Codex sessions

Use the repository's supported Node version and install the workspace dependencies.
For the browser checks, install Playwright Chromium with system dependencies,
or set `QWEN_APP_TEST_BROWSER` to an installed Chromium executable.
The mobile integration test also needs OpenSSL and Unix sockets.

```sh
node --test server/test/codex-native-*.test.mjs server/test/gateway-client-handshake.test.mjs web/test/codex-view.test.mjs
npm run test:codex-app
npm run test:mobile-layout
```

The handshake tests verify that only the configured personal owner can negotiate
`codex.sessions`. Service tests cover thread identity, approval expiry, queue
ordering, bounded history reads and recovery after a lost acknowledgement.

The browser test runs the Mobile React app against an authenticated Gateway.
Temporary Unix sockets simulate the Codex daemon and tmux pane inventory.
The test pairs a device, searches by tmux label, switches sessions, checks
independent drafts, sends a message and tests approval, cancellation and
reconnection. It verifies that reconnecting does not duplicate the submission.
Set `QWEN_APP_TEST_ARTIFACTS` to choose the screenshot directory.

Run `npm run lint`, `npm test`, `npm run build` and `npm run mobile:build`
for repository checks. The mobile build produces web assets. Native pairing,
Android back navigation, backgrounding, microphone behavior and signed packages
need separate device checks. See [setup and controls](codex-native-sessions.md)
before testing on an actual Codex daemon.
