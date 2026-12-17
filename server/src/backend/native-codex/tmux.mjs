import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { get } from 'node:http'

const run = promisify(execFile)
const format = ['session_name', 'window_index', 'pane_index', 'pane_current_command',
  'pane_current_path', 'pane_title'].map(name => `#{${name}}`).join('\t')

// Only read pane metadata. Titles are display hints, never addresses for input.
export async function localPanes() {
  const { stdout } = await run('tmux', ['list-panes', '-a', '-F', format], { timeout: 1500 })
  return stdout.split('\n').flatMap(line => {
    const [session, window, pane, command, cwd, title, ...extra] = line.split('\t')
    if (command !== 'codex' || !session || !cwd || !title || extra.length) return []
    return [{ session, address: `${session}:${window}.${pane}`, cwd, title }]
  })
}

export function readPanes(socketPath) {
  if (!socketPath) return localPanes()
  return new Promise((resolve, reject) => {
    const request = get({ socketPath, path: '/', signal: AbortSignal.timeout(1800) }, response => {
      let data = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        data += chunk
        if (data.length > 262144) request.destroy(new Error('Pane inventory too large'))
      })
      response.on('error', reject)
      response.on('end', () => {
        try { resolve(JSON.parse(data)) } catch (error) { reject(error) }
      })
    })
    request.on('error', reject)
  })
}

export function associatePanes(sessions, panes) {
  const matches = new Map()
  for (const pane of panes) {
    const title = pane.title.replace(/^[\u2800-\u28ff]\s*/, '').trim()
    const candidates = sessions.filter(s => s.cwd === pane.cwd && s.name &&
      (title === s.name || title.startsWith(s.name + ' | ')))
    if (candidates.length !== 1) continue
    const id = candidates[0].id
    const labels = matches.get(id) || []
    labels.push({ session: pane.session, address: pane.address })
    matches.set(id, labels)
  }
  return sessions.map(s => ({ ...s, panes: matches.get(s.id) || [] }))
}
