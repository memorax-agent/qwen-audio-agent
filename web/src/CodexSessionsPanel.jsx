import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { randomUUID } from '../../shared/runtime-crypto.mjs'
import { t } from './i18n.js'
import MessageContent from './MessageContent.jsx'
import { mergePage, sessionStatus, sessionTitle, timeline, userText } from './codex-view.js'

const icons = {
  back: 'm15 5-7 7 7 7',
  refresh: 'M20 10a8 8 0 1 0-1 7m1-13v6h-6',
  send: 'M12 20V4m-7 7 7-7 7 7',
  down: 'M12 4v16m-7-7 7 7 7-7',
  next: 'm9 6 6 6-6 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  terminal: 'm4 6 6 6-6 6m9 0h7',
  more: 'M5 12h.2m6.8 0h.2m6.8 0h.2',
  copy: 'M8 8h12v12H8zM4 15V4h11',
}

function Icon({ name }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24"><path d={icons[name]} /></svg>
}

function timeLabel(ms) {
  if (!ms) return ''
  const date = new Date(ms)
  const today = date.toDateString() === new Date().toDateString()
  return date.toLocaleString(undefined, today
    ? { hour: '2-digit', minute: '2-digit', hour12: false }
    : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
}

// Schedule the next read only after the previous one resolves. Invalidate stale
// reads on navigation, explicit refresh, backgrounding and successful writes.
function usePolling(active, read, delay) {
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const refresh = useCallback(() => setRevision(n => n + 1), [])
  useEffect(() => {
    if (!active) return
    let stopped = false
    let timer
    const poll = async () => {
      if (document.hidden) return
      try {
        const apply = await read()
        if (!stopped) { apply(); setError('') }
      } catch (reason) {
        if (!stopped) setError(reason.message)
      }
      if (!stopped) timer = setTimeout(poll, delay)
    }
    poll()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [active, read, revision, delay, refresh])
  return { refresh, error }
}

function Activity({ tools }) {
  const failed = tools.some(tool => tool.status === 'failed' || tool.exitCode > 0)
  const last = tools.at(-1)
  const label = tool => tool.command || tool.label || ({
    fileChange: t('修改文件'), webSearch: t('搜索网页'), mcpToolCall: t('调用工具'),
    contextCompaction: t('压缩上下文'), commandExecution: t('执行命令'),
  })[tool.type] || t('工具调用')
  return <details className={failed ? 'cx-tools failed' : 'cx-tools'}>
    <summary><span>{t('{n} 项操作', { n: tools.length })}{failed && ' · ' + t('有失败项')}</span>
      <code>{label(last)}</code></summary>
    {tools.map(tool => <div key={tool.id}>
      <pre>{label(tool)}</pre>
      {tool.aggregatedOutput && <pre className="cx-output">{tool.aggregatedOutput}</pre>}
      {tool.changes?.map(change => <pre key={change.path}>{change.path}{'\n'}{change.diff}</pre>)}
      {tool.exitCode != null && <small>exit {tool.exitCode} · {tool.durationMs} ms</small>}
    </div>)}
  </details>
}

function Message({ entry }) {
  const [copied, setCopied] = useState('')
  const { item, startedAtMs, tools } = entry
  if (tools) return <Activity tools={tools} />
  const user = item.type === 'userMessage'
  const content = user ? userText(item) : item.text
  if (!content) return null
  const copy = async () => {
    try { await navigator.clipboard.writeText(content); setCopied(t('已复制')) }
    catch { setCopied(t('请长按复制')) }
    setTimeout(() => setCopied(''), 1600)
  }
  return <article className={user ? 'user' : 'cx-answer'}>
    <div className="cx-meta">{user ? t('你') : 'Codex'} <time>{timeLabel(startedAtMs)}</time>
      <button aria-label={t('复制消息')} onClick={copy}>{copied || <Icon name="copy" />}</button>
    </div>
    <MessageContent role={user ? 'user' : 'assistant'} content={content} />
  </article>
}

function Conversation({ active, onMobileBack, session, request, drafts, onBack }) {
  const { id } = session
  const [history, setHistory] = useState(null)
  const [menu, setMenu] = useState(false)
  const [draft, setDraft] = useState(drafts.get(id)?.text || '')
  const [busy, setBusy] = useState('')
  const [failure, setFailure] = useState('')
  const [pending, setPending] = useState([])
  const [atBottom, setAtBottom] = useState(true)
  const log = useRef(null)
  const pinned = useRef(true)
  const prepend = useRef(null)
  const attached = useRef(false)
  const revision = useRef('')
  const input = useRef(null)
  useEffect(() => {
    if (!active || !onMobileBack) return
    return onMobileBack(() => {
      if (menu) setMenu(false)
      else if (!busy) onBack()
    })
  }, [active, onMobileBack, menu, busy, onBack])
  const read = useCallback(async () => {
    if (!attached.current) {
      await request({ action: 'attach', threadId: id })
      attached.current = true
    }
    try {
      const page = await request({ action: 'history', threadId: id, revision: revision.current })
      return () => {
        if (page.unchanged) return
        revision.current = page.revision || ''
        setHistory(prev => mergePage(prev, page))
        setPending(prev => prev.filter(msg => page.queued?.includes(msg.queueId)
          && !page.items.some(({ item }) => item.type === 'userMessage' && !msg.seen.has(item.id) && userText(item) === msg.text)))
      }
    } catch (error) {
      if (/attach|disconnected/i.test(error.message)) attached.current = false
      throw error
    }
  }, [request, id])
  const running = history?.thread?.status?.type === 'active'
  const { refresh, error } = usePolling(active && !busy, read, running || pending.length ? 1200 : 3000)
  const rows = useMemo(() => timeline(history?.items || []), [history])
  const jump = () => {
    pinned.current = true
    setAtBottom(true)
    log.current.scrollTop = log.current.scrollHeight
  }
  useLayoutEffect(() => {
    if (!active) return
    const node = log.current
    if (prepend.current) {
      const { height, top } = prepend.current
      // When the newest page fits on screen, bring older content into view
      // instead of keeping the viewport stuck at the bottom.
      pinned.current = false
      setAtBottom(false)
      node.scrollTop = Math.max(0, top + node.scrollHeight - height - (height <= node.clientHeight + 64 ? node.clientHeight * .75 : 0))
      prepend.current = null
    } else if (pinned.current) node.scrollTop = node.scrollHeight
  }, [active, history, pending])
  useEffect(() => {
    const node = log.current
    const observer = new ResizeObserver(() => {
      if (pinned.current) node.scrollTop = node.scrollHeight
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const updateDraft = text => {
    setDraft(text)
    drafts.set(id, { text })
  }
  const action = async (name, body = {}) => {
    if (busy) return
    setBusy(name)
    setMenu(false)
    setFailure('')
    try {
      const result = await request({ action: name, threadId: id, ...body })
      if (name === 'history') {
        prepend.current = { top: log.current.scrollTop, height: log.current.scrollHeight }
        setHistory(prev => mergePage(prev, result, true))
      }
      if (name === 'send') {
        if (['unconfirmed', 'start-unconfirmed'].includes(result.status)) {
          setFailure(t('提交结果未确认，请检查原会话；不要重复发送。') + ' ' + (result.error || ''))
          return
        }
        setPending(prev => [...prev, {
          queueId: result.queueId, text: body.text, status: result.status,
          seen: new Set(history.items.filter(({ item }) => item.type === 'userMessage').map(({ item }) => item.id)),
        }])
        updateDraft('')
        if (result.error) setFailure(result.error)
        jump()
        input.current.style.height = ''
      }
      if (name === 'detach') onBack()
    } catch (reason) {
      setFailure(name === 'send' ? t('提交结果未确认，请检查原会话；不要重复发送。') + ' ' + reason.message : reason.message)
    } finally { setBusy('') }
  }
  const submit = event => {
    event.preventDefault()
    if (!draft.trim() || busy || !history || error) return
    // Reuse the same key after a lost response, including after navigating back.
    const requestId = drafts.get(id)?.requestId || randomUUID()
    drafts.set(id, { text: draft, requestId })
    action('send', { text: draft.trim(), requestId })
  }
  const permissions = history?.permissions || []
  const status = history?.thread?.status || session.status
  const title = sessionTitle(session)
  return <>
    <div className="cx-head">
      <button className="cx-icon" onClick={onBack} disabled={!!busy} aria-label={t('返回会话列表')}><Icon name="back" /></button>
      <div className="cx-heading"><strong>{title}</strong>
        <small><i data-state={status?.type} />{error ? t('正在重连') : !history ? t('正在连接') : sessionStatus(status)}
          {' · '}{session.panes?.length ? session.name : session.cwd}</small>
      </div>
      <button className="cx-icon" onClick={() => setMenu(!menu)} aria-expanded={menu} aria-label={t('会话选项')}><Icon name="more" /></button>
    </div>
    {menu && <div className="cx-menu">
      <strong>{session.name}</strong>
      <code>{session.cwd}</code>
      <small>{session.panes?.map(pane => pane.address).join(' · ')} {history?.thread?.model || session.model}</small>
      <small>{id}</small>
      <div><button onClick={() => { setMenu(false); refresh() }}>{t('刷新')}</button>
        <button disabled={!!busy} onClick={() => action('detach')}>{t('断开连接')}</button></div>
    </div>}
    <div className="codex-session-history" ref={log} onScroll={event => {
      const node = event.currentTarget
      pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 64
      setAtBottom(pinned.current)
    }}>
      {history?.nextCursor && <button className="cx-older" disabled={!!busy} onClick={() => action('history', { cursor: history.nextCursor })}>{t('加载更早记录')}</button>}
      {!rows.length && !error && <div className="cx-empty">{history ? t('暂无消息') : t('正在同步会话…')}</div>}
      {rows.map(entry => <Message key={entry.item.id} entry={entry} />)}
      {history?.turn?.status === 'failed' && <p className="cx-error">{history.turn.error || t('运行出错')}</p>}
      {history?.turn?.status === 'interrupted' && <small>{t('已打断')}</small>}
      {pending.map(msg => <article className="user" key={msg.queueId}>
        <div className="message-body">{msg.text}</div><small>{msg.status === 'queued' ? t('已排队') : t('已提交')}</small>
      </article>)}
      {history?.queued?.length > 0 && <small>{t('已排队 {n} 条', { n: history.queued.length })}</small>}
      {busy === 'send' && <small role="status">{t('发送中…')}</small>}
      {running && <div className="cx-working" role="status">{sessionStatus(status)}…</div>}
    </div>
    {!atBottom && <button className="cx-down" onClick={jump}><Icon name="down" />{t('回到最新')}</button>}
    {permissions.length > 0 && <div className="cx-permissions">
      {permissions.map(permission => <div key={permission.id}>
        <strong>{t('等待授权')}</strong>
        <pre>{permission.params.command || permission.params.reason || permission.method}</pre>
        <details><summary>{t('详情')}</summary><pre>{JSON.stringify(permission.params, null, 2)}</pre></details>
        {permission.actionable ? ['decline', 'accept'].map(decision =>
          <button key={decision} disabled={!!busy} onClick={() => action('permission', { requestId: permission.id, decision })}>
            {decision === 'accept' ? t('允许一次') : t('拒绝')}
          </button>) : <p>{t('请在原终端处理此请求')}</p>}
      </div>)}
    </div>}
    {(failure || error) && <div className="cx-error" role="alert">{failure || error}
      <button onClick={() => { setFailure(''); refresh() }}>{t('刷新')}</button>
    </div>}
    <form className="cx-compose" onSubmit={submit}>
      <textarea ref={input} rows={1} aria-label={t('追加指令')} maxLength={32000} value={draft}
        placeholder={t('发给 {name}', { name: title })} readOnly={busy === 'send'}
        onChange={event => {
          updateDraft(event.target.value)
          event.target.style.height = 'auto'
          event.target.style.height = event.target.scrollHeight + 'px'
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && !window.matchMedia('(pointer: coarse)').matches) submit(event)
        }} />
      {(running || history?.queued?.length > 0) && <button className="cx-stop" type="button" disabled={!!busy}
        aria-label={t('停止当前任务及本客户端排队指令')} onClick={() => {
          if (window.confirm(t('停止当前任务及本客户端排队指令') + '？')) action('cancel')
        }}><span /></button>}
      <button className="cx-send" aria-label={t('发送到原会话')} disabled={!!busy || !draft.trim() || !history || !!error}>
        {busy === 'send' ? '…' : <Icon name="send" />}
      </button>
    </form>
  </>
}

export default function CodexSessionsPanel({ active, onMobileBack, codexRequest }) {
  const [sessions, setSessions] = useState(null)
  const [selected, setSelected] = useState(null)
  const back = useCallback(() => setSelected(null), [])
  const [filter, setFilter] = useState('')
  const drafts = useRef(new Map())
  const read = useCallback(async () => {
    const data = await codexRequest({ action: 'list' })
    return () => setSessions(data.sessions)
  }, [codexRequest])
  const { refresh, error } = usePolling(active && !selected, read, 5000)
  const visible = (sessions || []).filter(s => [sessionTitle(s), s.name, s.cwd, s.id]
    .join(' ').toLowerCase().includes(filter.trim().toLowerCase()))
    .sort((a, b) => Number(!!b.panes?.length) - Number(!!a.panes?.length)
      || Number(b.status?.type === 'active') - Number(a.status?.type === 'active')
      || (b.updatedAt || 0) - (a.updatedAt || 0))
  return <section className="codex-sessions-panel" aria-label={t('Codex 会话')} hidden={!active}>
    {selected ? <Conversation onMobileBack={onMobileBack} key={selected.id} session={selected} request={codexRequest} active={active} drafts={drafts.current} onBack={back} /> : <>
      <div className="cx-head">
        <div className="cx-heading"><strong>{t('Codex 会话')}</strong><small>{t('已加载 {n} 个会话', { n: sessions?.length ?? '…' })}</small></div>
        <button className="cx-icon" onClick={refresh} aria-label={t('刷新')}><Icon name="refresh" /></button>
      </div>
      <label className="cx-search"><Icon name="search" /><input type="search" placeholder={t('搜索会话或目录')} value={filter} onChange={event => setFilter(event.target.value)} /></label>
      {error && <div className="cx-error" role="alert">{error}</div>}
      <div className="cx-list">
        {!visible.length && !error && <div className="cx-empty">{!sessions ? t('正在同步会话…') : filter ? t('没有匹配的会话') : t('暂无会话，请先在电脑上打开 Codex。')}</div>}
        {[true, false].map(linked => {
          const group = visible.filter(s => !!s.panes?.length === linked)
          return group.length > 0 && <div key={String(linked)}>
            <h3>{linked ? 'TMUX' : t('其他会话')} · {group.length}</h3>
            <ul>{group.map(session => <li key={session.id}>
              <button onClick={() => setSelected(session)}>
                <span className="cx-terminal"><Icon name="terminal" /></span>
                <span className="cx-info"><strong>{sessionTitle(session)}</strong>
                  {linked && <span>{session.name}</span>}
                  <small dir="rtl"><bdi>{session.cwd}</bdi></small>
                </span>
                <span className="cx-state"><span><i data-state={session.status?.type} />{sessionStatus(session.status)}</span>
                  <time>{timeLabel(session.updatedAt * 1000)}</time></span>
                <Icon name="next" />
              </button>
            </li>)}</ul>
          </div>
        })}
      </div>
    </>}
  </section>
}
