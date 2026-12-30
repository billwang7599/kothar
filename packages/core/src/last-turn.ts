// What a space's finished turn was about, for the Inbox's Replies (shared.ts LastTurn): the user's last words and the
// start of the final answer, read from the end of the chat's log. Nothing is written for it, so it's right after a
// restart, for chats from before it existed, and once a message is edited, deleted or forgotten.
import { QUIT_MID_TURN, type ChatEntry, type LastTurn } from './shared.ts'

export const ASKED_CHARS = 300
export const ANSWER_CHARS = 1_200
const ERROR_CHARS = 300

const isEnd = (e: ChatEntry) => e.type === 'turn.completed' || e.type === 'session.ended'

/** The text's start, cut between words (or anywhere, in a script without spaces), with "…" when any is left out. */
export function startOf(text: string, max: number): string {
  const whole = text.trim()
  if (whole.length <= max) return whole
  let at = max
  while (at > max / 2 && !/\s/.test(whole[at]!)) at--
  // No space near: cut there, but never through a character made of two halves.
  if (at <= max / 2) at = /[\uD800-\uDBFF]/.test(whole[max - 1]!) ? max - 1 : max
  return `${whole.slice(0, at).trimEnd()}…`
}

/** startOf for Markdown: a code block the cut falls in is closed, so it doesn't take in what's drawn after it. */
export function markdownStart(text: string, max: number): string {
  const start = startOf(text, max)
  if (!start.endsWith('…') || start === text.trim()) return start
  let open: string | undefined
  for (const line of start.split('\n')) {
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (!fence) continue
    if (open === undefined) open = fence
    else if (fence[0] === open[0] && fence.length >= open.length) open = undefined
  }
  return open === undefined ? start : `${start}\n${open}`
}

/**
 * The words that led to the end of these entries, newest first: the user's own, also ones sent while a turn ran; or, when
 * another space asked for the work, that space's, under its name. Subagents' reports, answers from other spaces,
 * extensions' messages and Kothar's own prompts only carry on what was asked before them.
 */
function askedIn(entries: readonly ChatEntry[], before: number): Pick<LastTurn, 'asked' | 'askedBy'> {
  for (let i = before - 1; i >= 0; i--) {
    const e = entries[i]!
    if (e.type === 'worker.report' && e.space && !e.space.reply && !e.quiet) return { asked: startOf(e.text, ASKED_CHARS), askedBy: e.name }
    // Logs from before subagents' reports had an entry of their own hold them as messages.
    if (e.type !== 'user.message' || e.from !== undefined || e.text.startsWith('[subagent "')) continue
    // A message of files alone is known by their names.
    const words = e.text.trim() || (e.attachments ?? []).map((a) => a.name).join(', ')
    if (words) return { asked: startOf(words, ASKED_CHARS) }
  }
  return {}
}

/**
 * The finished turn that made the chat unread (doneAt, its end), or its latest: later ones may have only answered other
 * spaces. Undefined when none has ended.
 */
export function lastTurnOf(entries: readonly ChatEntry[], doneAt?: string): LastTurn | undefined {
  const unseen = doneAt === undefined ? -1 : entries.findLastIndex((e) => isEnd(e) && e.at === doneAt)
  const at = unseen < 0 ? entries.findLastIndex(isEnd) : unseen
  if (at < 0) return undefined
  const end = entries[at] as Extract<ChatEntry, { type: 'turn.completed' | 'session.ended' }>
  // The answer is what this turn said last; nothing from the turn before it stands in for a turn that said nothing.
  let answer = ''
  for (let i = at - 1; i >= 0 && !isEnd(entries[i]!); i--) {
    const e = entries[i]!
    if (e.type !== 'text.completed' || !e.text.trim()) continue
    answer = markdownStart(e.text, ANSWER_CHARS)
    break
  }
  const stopped = end.errorKind === 'interrupted' || end.error === 'Interrupted'
  const error = stopped || !end.error ? undefined : end.error === QUIT_MID_TURN ? 'Kothar closed before it finished.' : startOf(end.error, ERROR_CHARS)
  return { ...askedIn(entries, at), ...(answer && { answer }), ...(stopped && { stopped }), ...(error && { error }) }
}
