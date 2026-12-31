import type { TurnErrorKind } from '@kothar/extension-api'
import { DISK_FULL_WORDS, failedTurn, resetWords, saysDiskFull } from '@kothar/core/shared'
import type { ChatView, Item } from '../state.ts'

/** Why a turn failed, as the transcript says it: the engine's kinds, plus the ones it doesn't tell apart. */
type ErrorReason = Exclude<TurnErrorKind, 'other' | 'auth'> | 'signIn' | 'tooOld' | 'tooLong' | 'diskFull' | 'other'

const SIGN_IN = /not (?:logged|signed) in|log ?in again|sign ?in again|please (?:log|sign) ?in|unauthori[sz]ed|\b401\b|invalid (?:api[ _-]?key|x-api-key|token)|authentication(?:_error| failed| required)|oauth token (?:has )?expired|credentials? (?:expired|invalid|missing)/i
const TOO_LONG = /prompt is too long|context (?:length|window)|maximum context|too many tokens|input (?:is )?too long|request (?:entity )?too large|\b413\b|exceeds? the (?:model's )?(?:maximum|context)/i
// What every engine's error says, for logs from before the core kept errorKind.
const LIMIT = /usage limit|hit your (?:[\w-]+ )?limit|rate[_ ]?limit|out of (?:extra )?usage|too many requests|\b429\b/i
const NETWORK = /\b(?:ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH)\b|getaddrinfo|fetch failed|failed to fetch|connection (?:error|reset|refused|closed|lost|failed)|socket hang up|network (?:error|is unreachable)|request timed out|you(?:'|’)?re offline/i
// The engine's service failing on its side (a plain 500 too), which isn't the user's to fix.
const OVERLOADED = /overloaded|internal server error|service unavailable|bad gateway|gateway time-?out|temporarily unavailable|servers are currently busy|high demand|at capacity|(?:api error|error|status|http)\W{0,3}5(?:00|02|03|04|29)\b/i

// How a program turns down the options it was started with, as the first thing it says (the engines' argument parsers:
// commander, clap, yargs, Go's flag), or its own help, whose start the kept end of a long error may have lost.
const BAD_OPTIONS =
  /^(?:error: (?:unknown (?:option|command) '|(?:unexpected|unrecognized) (?:argument|subcommand) '|option '-[^\n]*' argument [^\n]* is invalid)|unknown (?:arguments?|(?:shorthand )?flag): |flags? provided but not defined: -)/i
const OWN_HELP = /^Options:\n[\s\S]*^ +-h, --help\b|^Available subcommands:$|^For more information, try '--help'\.$/m

/**
 * Whether the engine stopped at the options Kothar starts it with, so it's likely older than Kothar needs: it says so,
 * and nothing ran since the turn's message. The same words from a command the agent ran are never this: that turn has
 * the command in it.
 */
export function engineTooOld(items: readonly Item[], error: Item): boolean {
  if (error.kind !== 'error' || (error.errorKind && error.errorKind !== 'other')) return false
  const text = error.text.trim()
  if (!BAD_OPTIONS.test(text) && !OWN_HELP.test(text)) return false
  for (let i = items.lastIndexOf(error) - 1; i >= 0; i--) {
    const { kind } = items[i]!
    if (kind === 'user' || kind === 'report') return true
    // An earlier try's error, or a note, isn't work.
    if (kind !== 'error' && kind !== 'note' && kind !== 'usage') return false
  }
  return false
}

export function errorReason(text: string, kind?: TurnErrorKind): ErrorReason {
  if (kind === 'interrupted' || text === 'Interrupted') return 'interrupted'
  if (kind === 'auth') return 'signIn'
  if (kind && kind !== 'other') return kind
  if (saysDiskFull(text)) return 'diskFull'
  if (SIGN_IN.test(text)) return 'signIn'
  if (TOO_LONG.test(text)) return 'tooLong'
  if (LIMIT.test(text)) return 'rate_limit'
  if (NETWORK.test(text)) return 'network'
  if (OVERLOADED.test(text)) return 'overloaded'
  return 'other'
}

/** Whether the chat's last turn failed for its sign-in: that message offers the sign-in, while its login is signed out. */
export function failedForSignIn(chat: ChatView): boolean {
  const end = failedTurn((chat.entries ?? []).filter((e) => e.type !== 'thinking.shown'), chat.from ?? 0)?.end
  const error = end !== undefined && chat.items.find((i) => i.kind === 'error' && i.entry === end)
  return !!error && error.kind === 'error' && errorReason(error.text, error.errorKind) === 'signIn'
}

const SENTENCES: Record<Exclude<ErrorReason, 'other' | 'interrupted'>, string> = {
  // Also said once a known reset has passed, so it holds either way. No advice: Kothar carries on by itself once the
  // limit resets (Reconnect's pause above the message box says when), and Try again shows when it can help.
  rate_limit: 'You’ve reached your usage limit.',
  signIn: 'Your AI needs you to sign in again.',
  network: 'Lost the connection to your AI.',
  overloaded: 'Your AI is having trouble right now.',
  tooOld: 'This engine may be too old for Kothar.',
  tooLong: 'This is too long for the model. Send less text or fewer files.',
  diskFull: DISK_FULL_WORDS,
}
// What to do about it, said only while it's the user's to do (errorWords' goesOn).
const ADVICE: Partial<Record<ErrorReason, string>> = {
  network: ' Check your connection and try again.',
  overloaded: ' Try again in a moment.',
  tooOld: ' Update it, then try again.',
  other: ' Try again, or pick another model.',
}
const UNKNOWN = 'Your AI stopped with an error.'
// The core's words for an engine that quit (exit-words.ts engineStopped): its code goes under Details.
const EXIT_CODE = / \(exit code \d+\)\.$/
// An unknown error this short, and not JSON, reads well enough as it is.
const PLAIN_ENOUGH = 160

/**
 * What the transcript leads with for a turn's error, and whether the engine's own words fold away under it. resetsAt:
 * when the engine said its usage limit lifts; named only while it's still ahead. quiet: nothing went wrong that the
 * user must act on (a usage limit lifts by itself), so it reads muted, not red. goesOn: Kothar carries the turn on by
 * itself (Reconnect's bar says when), or already has, so nothing tells the user to try again. tooOld: engineTooOld.
 */
export function errorWords(
  text: string,
  kind?: TurnErrorKind,
  resetsAt?: string,
  now = new Date(),
  goesOn = false,
  tooOld = false,
): { sentence: string; details?: string; quiet?: true } {
  const reason = tooOld ? 'tooOld' : errorReason(text, kind)
  if (reason === 'interrupted') return { sentence: text }
  if (reason === 'rate_limit') {
    const reset = resetsAt ? new Date(resetsAt) : undefined
    const ahead = reset && reset.getTime() > now.getTime()
    return { sentence: ahead ? `You’ve reached your usage limit. It resets ${resetWords(reset, now)}.` : SENTENCES.rate_limit, details: text, quiet: true }
  }
  if (reason !== 'other') return { sentence: SENTENCES[reason] + ((!goesOn && ADVICE[reason]) || ''), details: text }
  if (EXIT_CODE.test(text) && text.length <= PLAIN_ENOUGH) return { sentence: text.replace(EXIT_CODE, '.') + (goesOn ? '' : ' Try again.'), details: text }
  if (text.length <= PLAIN_ENOUGH && !/[{}[\]]/.test(text)) return { sentence: text }
  return { sentence: UNKNOWN + ((!goesOn && ADVICE.other) || ''), details: text }
}
