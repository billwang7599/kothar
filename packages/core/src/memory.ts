import type { Attachment, ChatEntry, MemoryMessage, MessageKind, WorkerReport } from './shared.ts'

// What every chat needs of its history: its log read as numbered messages, and the history a fresh session is
// seeded with when no extension provides a memory (the Memory extension does by default). Without one, a session sees a
// window of the latest messages in full, the oldest dropped first, and is told how many were dropped. No summaries, no
// model calls, no tools.

// The Memory extension's budget for the latest messages in full plus its lines (40,000 + 48,000), so a session sees at
// most as much with the extension off as with it on.
export const WINDOW_MAX_CHARS = 88_000

// again: a copy the turn runs again with (ChatEntry again).
export type Report = { text: string; report: WorkerReport; again?: true }

// How a worker's report reads to its lead, in memory and in the prompt that delivers it.
export const CHANGES_WAITING =
  "Its changes are on its own branch, not yet in the space's. They wait for review: the user can merge, squash, " +
  'discard or keep them from the report, and you can with review_subagent (the user approves merges and discards, ' +
  'unless Allow all is on). Work it sent for review on a branch of its own goes in through that review, not a merge: ' +
  'done removes its copy once that branch is pushed.'

export function reportText({ text, report: { chatId, name, error, from, changes, space } }: Report) {
  if (space?.reply) {
    // No answer is coming (space-messages.ts UNANSWERED), or the turn ended before it said anything: just why.
    if (!text && error) return `No reply from the space "${name}" (${chatId}) to your message: ${error}`
    const early = error ? `\n\n(Its turn ended early: ${error})` : ''
    return `Reply from the space "${name}" (${chatId}) to your message:\n\n${text || '(No reply)'}${early}`
  }
  if (space) {
    return (
      `Message from the space "${name}" (${chatId}), sent by its agent, not the user:\n\n${text}\n\n` +
      `Your final reply this turn goes back to "${name}" on its own, so just answer; don't send it with send_message.`
    )
  }
  if (from !== undefined) {
    const failed = error ? `\n\n(It ended early: ${error})` : ''
    return `Report from the ${from} extension, "${name}":\n\n${text || '(No reply)'}${failed}`
  }
  const early = error ? `\n\n(The turn ended early: ${error})` : ''
  const waiting = changes?.length ? `\n\n${CHANGES_WAITING}\n${changes.join('\n')}` : ''
  return `Report from subagent "${name}" (${chatId}):\n\n${text || '(No reply)'}${early}${waiting}`
}

export function withAttachments(text: string, attachments: Attachment[] = []) {
  if (!attachments.length) return text
  const list = ['Attached files:', ...attachments.map((a) => `- ${a.path} (${a.mimeType})`)].join('\n')
  return text ? `${text}\n\n${list}` : list
}

export function messagesOf(entries: ChatEntry[]): MemoryMessage[] {
  return numbered(entries).messages.slice()
}

// Where each message is in the log: message id → entry index (forget reads ids the agent saw this way).
export function messageEntries(entries: ChatEntry[]): number[] {
  return numbered(entries).at.slice()
}

// Both at once: each call checks the whole log, so a turn, which needs both, asks once.
export function numberedLog(entries: ChatEntry[]) {
  const { messages, at } = numbered(entries)
  return { messages: messages.slice(), at: at.slice() }
}

// Numbering a log builds every message's text (tool inputs as JSON, reports, attachments), and a long chat's log is
// numbered on every new entry (the Memory status line, its view, each turn). A log only grows between edits, so what was
// numbered is kept per log array and only new entries are numbered. An edit replaces entries in place (a removed
// message's becomes entry.removed), so the kept entries are checked one by one, by identity, before they're trusted,
// and numbered again only from the first that changed.
const numberedLogs = new WeakMap<ChatEntry[], { entries: ChatEntry[]; messages: MemoryMessage[]; at: number[] }>()

function numbered(entries: ChatEntry[]) {
  let kept = numberedLogs.get(entries)
  if (!kept) numberedLogs.set(entries, (kept = { entries: [], messages: [], at: [] }))
  const changed = kept.entries.findIndex((entry, i) => entry !== entries[i])
  if (changed >= 0) {
    const messages = kept.at.findIndex((index) => index >= changed)
    kept.entries.length = changed
    if (messages >= 0) kept.messages.length = kept.at.length = messages
  }
  const added = numberedFrom(entries, kept.entries.length, kept.messages.length)
  for (let i = kept.entries.length; i < entries.length; i++) kept.entries.push(entries[i]!)
  // Frozen, and the lists copied by every caller, so what's kept can't be changed.
  for (const message of added.messages) kept.messages.push(Object.freeze(message))
  for (const index of added.at) kept.at.push(index)
  return kept
}

// What stands in memory for a message the turn ran again with (ChatEntry again): the message is just above. It keeps its
// place, so ids are the same as in a Kothar from before copies were marked, and a note, so the last message asked is
// still the real one.
export const SENT_AGAIN = 'Kothar ran the turn again with the same message.'

// The messages in entries from start on, numbered from firstId.
function numberedFrom(entries: ChatEntry[], start: number, firstId: number) {
  const messages: MemoryMessage[] = []
  const at: number[] = []
  let index = start
  const add = (kind: MessageKind, when: string, text: string) => {
    messages.push({ id: firstId + messages.length, kind, at: when, text })
    at.push(index)
  }
  for (; index < entries.length; index++) {
    const entry = entries[index]!
    if ((entry.type === 'user.message' || entry.type === 'worker.report') && entry.again) {
      add('note', entry.at, SENT_AGAIN)
      continue
    }
    if (entry.type === 'user.message') {
      const kind = entry.text.startsWith('[subagent "') ? 'work' : 'user'
      add(kind, entry.at, withAttachments(entry.text, entry.attachments))
    }
    if (entry.type === 'worker.report') {
      const { text, chatId, name, error, from, changes, space } = entry
      const report = { chatId, name, ...(error && { error }), ...(from !== undefined && { from }), ...(changes?.length && { changes }), ...(space && { space }) }
      add('work', entry.at, reportText({ text, report }))
    }
    if (entry.type === 'text.completed') add('talk', entry.at, entry.text)
    if (entry.type === 'tool.started') add('tool', entry.at, `${entry.name} ${JSON.stringify(entry.input) ?? ''}`.trim())
    if (entry.type === 'tool.completed') add('echo', entry.at, entry.isError ? `(error) ${entry.output}` : entry.output)
    if ((entry.type === 'turn.completed' || entry.type === 'session.ended') && entry.error) {
      add('note', entry.at, `Turn ended early: ${entry.error}`)
    }
  }
  return { messages, at }
}

const escapeTag = (text: string, tag: string) => text.replace(new RegExp(`</(${tag})`, 'gi'), '<\\/$1')
const messageText = ({ id, kind, text }: MemoryMessage) =>
  `<message id="${id}" kind="${kind}">\n${escapeTag(text, 'message')}\n</message>`

// The latest messages in full, newest first while they fit WINDOW_MAX_CHARS. The last message from the user (or a
// worker) and the reply after it always stay, however long, as the Memory extension's view keeps them.
export function windowView(messages: MemoryMessage[], maxChars = WINDOW_MAX_CHARS) {
  if (!messages.length) return ''
  const asked = messages.findLastIndex((m) => m.kind === 'user' || m.kind === 'work')
  const lastTalk = messages.findLastIndex((m) => m.kind === 'talk')
  const kept = new Map<number, string>()
  for (const id of new Set([asked, lastTalk > asked ? lastTalk : -1])) {
    if (id >= 0) kept.set(id, messageText(messages[id]!))
  }
  let budget = maxChars - [...kept.values()].reduce((sum, text) => sum + text.length, 0)
  for (let id = messages.length - 1; id >= 0; id--) {
    if (kept.has(id)) continue
    const text = messageText(messages[id]!)
    if (text.length > budget) break
    budget -= text.length
    kept.set(id, text)
  }
  const shown = [...kept].sort(([a], [b]) => a - b).map(([, text]) => text)
  const dropped = messages.length - kept.size
  const note = dropped
    ? [`(${dropped} of the ${messages.length} messages so far are left out: only the latest that fit are shown.)`]
    : []
  return [...note, ...shown].join('\n\n')
}

// What a memory gives a session: its view as one text, or split for the prompt cache (the Memory extension's
// splitView): a stable part that stays byte for byte the same from message to message until the memory rebuilds it,
// and the messages since. The stable part goes at the very end of the session's instructions, where engines cache it
// (memoryInstructionsPart); the recent part starts the prompt.
export type MemoryView = string | { stable: string; recent: string }

// The view as one text, oldest first (a worker's frozen view of its parent, the Inspector).
export const viewText = (view: MemoryView) =>
  typeof view === 'string' ? view : [view.stable, view.recent].filter(Boolean).join('\n\n')

export const STABLE_VIEW_HEAD = "This is the conversation so far, up to the newest messages (they come with the user's message):"
export const RECENT_VIEW_HEAD = 'The newest messages, after the conversation in your instructions:'

// The stable part as it ends the session's instructions, or '' when the view isn't split.
export const memoryInstructionsPart = (view: MemoryView) =>
  typeof view === 'string' || !view.stable ? '' : `${STABLE_VIEW_HEAD}\n\n${view.stable}`

// One labelled part of a turn's prompt, for the Inspector: joined with a blank line they make the prompt exactly.
// kind: the memory's view, a worker's report, the user's message, or Kothar's own prompt carrying on a turn.
export type PromptPart = { kind: 'view' | 'report' | 'message' | 'kothar'; text: string }

// The view's part of the prompt: all of it, or with a split view only the messages since the stable part.
function viewParts(view: MemoryView): PromptPart[] {
  if (typeof view === 'string') return view ? [{ kind: 'view', text: `This is the conversation so far:\n\n${view}` }] : []
  if (!view.stable) return view.recent ? [{ kind: 'view', text: `This is the conversation so far:\n\n${view.recent}` }] : []
  return view.recent ? [{ kind: 'view', text: `${RECENT_VIEW_HEAD}\n\n${view.recent}` }] : []
}

const hasView = (view: MemoryView) => (typeof view === 'string' ? !!view : !!(view.stable || view.recent))

// The prompt that starts a turn: the history so far, then workers' reports and the user's message.
export function seededParts(view: MemoryView, message: string, reports: Report[] = []): PromptPart[] {
  if (!reports.length && !hasView(view)) return [{ kind: 'message', text: message }]
  const fromUser = message || !reports.length ? [{ kind: 'message' as const, text: `New message from the user:\n\n${message}` }] : []
  const incoming: PromptPart[] = [...reports.map((report) => ({ kind: 'report' as const, text: reportText(report) })), ...fromUser]
  return [...viewParts(view), ...incoming]
}

// A prompt from Kothar that carries on the chat's last turn; the view shows how far that turn got.
export function continuationParts(view: MemoryView, text: string): PromptPart[] {
  if (!hasView(view)) return [{ kind: 'kothar', text }]
  return [...viewParts(view), { kind: 'kothar', text: `From Kothar:\n\n${text}` }]
}

const joined = (parts: PromptPart[]) => parts.map((part) => part.text).join('\n\n')
export const seededPrompt = (view: MemoryView, message: string, reports: Report[] = []) => joined(seededParts(view, message, reports))
export const continuationPrompt = (view: MemoryView, text: string) => joined(continuationParts(view, text))
