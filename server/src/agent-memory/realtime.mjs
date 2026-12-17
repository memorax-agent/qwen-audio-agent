import { draftReply } from './confirmation.mjs'
import { groundedOperation, userOperation } from './delegation.mjs'

const backchannel = /^(?:恩+|嗯+|哦+|噢+)[，,。！!\s]*$/u
const correctionOnly = /^(?:说错了?|不对)[。！!，,\s]*$/u

// Remember the previous proposal for one turn, never its authorization or ID.
// Smart turn detection may split “等等，说错了” and the new location.
export function realtimeInput(transcript, pending, previous) {
  const prior = pending
    ? { action: pending.action, content: pending.content, query: pending.query }
    : previous
  const reply = draftReply(pending, backchannel.test(transcript) ? '嗯' : transcript)
  let text = transcript.replace(/^(?:等等|等一下)[，,、。\s]*/u, '')
  if (prior?.subject) {
    const location = /^([^，,。]{0,24}?)(?:放)?在(.+)$/u.exec(text)
    if (location && prior.subject.endsWith(location[1])) text = '不对，' + prior.subject + '在' + location[2]
  }
  let statement = userOperation(text, prior)
  if (correctionOnly.test(text) && prior?.content) {
    const subject = /^([^，,。]{1,24}?)(?:放在了?|在)/u.exec(prior.content)?.[1]
    if (subject) statement = { action: prior.action, query: prior.query, subject }
  }
  return { prior, statement, reply, normalized: text === transcript ? undefined : text }
}

// Realtime ASR can finish several seconds after a tool call. Ground even an
// incomplete update before validating arguments, but never borrow another turn.
export async function realtimeOperation(session, hint, turnId) {
  const text = await session.transcripts.transcript(turnId, 5000)
  if (!text || session.turnId !== turnId) return { action: 'clarify' }
  const { normalized, prior } = session.realtime
  return groundedOperation(hint, normalized ?? text, session.pending, prior)
}

export function needsConfirmation(session) {
  return session.pending && session.realtime.reply?.action === 'clarify'
}
