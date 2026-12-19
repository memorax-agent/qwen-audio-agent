export function sessionTitle(session) {
  return session.panes?.map(pane => pane.session).join(' / ') || session.name
}
