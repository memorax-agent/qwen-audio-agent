// Optional helper for a Gateway on another host. Forward this private socket
// alongside the daemon socket. There is no TCP listener or command endpoint.
import { createServer } from 'node:http'
import { isAbsolute } from 'node:path'
import { localPanes } from './tmux.mjs'

const path = process.argv[2]
if (!path || !isAbsolute(path)) throw new Error('Expected an absolute Unix socket path')
process.umask(0o077)
createServer(async (_req, res) => {
  const panes = await localPanes().catch(() => [])
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(panes))
}).listen(path)
