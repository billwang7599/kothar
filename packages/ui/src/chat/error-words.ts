import type { TurnErrorKind } from '@kothar/extension-api'

/** Why a turn failed, as the transcript says it: the engine's kinds, plus two it doesn't tell apart. */
export type ErrorReason = Exclude<TurnErrorKind, 'other' | 'auth'> | 'signIn' | 'tooLong' | 'other'

const SIGN_IN = /not (?:logged|signed) in|log ?in again|sign ?in again|please (?:log|sign) ?in|unauthori[sz]ed|\b401\b|invalid (?:api[ _-]?key|x-api-key|token)|authentication(?:_error| failed| required)|oauth token (?:has )?expired|credentials? (?:expired|invalid|missing)/i
const TOO_LONG = /prompt is too long|context (?:length|window)|maximum context|too many tokens|input (?:is )?too long|request (?:entity )?too large|\b413\b|exceeds? the (?:model's )?(?:maximum|context)/i
// What every engine's error says, for logs from before the core kept errorKind.
const LIMIT = /usage limit|hit your (?:[\w-]+ )?limit|rate[_ ]?limit|out of (?:extra )?usage|too many requests|\b429\b/i
const NETWORK = /\b(?:ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH)\b|getaddrinfo|fetch failed|failed to fetch|connection (?:error|reset|refused|closed|lost|failed)|socket hang up|network (?:error|is unreachable)|request timed out|you(?:'|’)?re offline/i
const OVERLOADED = /overloaded|service unavailable|bad gateway|gateway time-?out|temporarily unavailable|servers are currently busy|high demand|at capacity|(?:api error|error|status|http)\W{0,3}5(?:02|03|04|29)\b/i

export function errorReason(text: string, kind?: TurnErrorKind): ErrorReason {
  if (kind === 'interrupted' || text === 'Interrupted') return 'interrupted'
  if (kind === 'auth') return 'signIn'
  if (kind && kind !== 'other') return kind
  if (SIGN_IN.test(text)) return 'signIn'
  if (TOO_LONG.test(text)) return 'tooLong'
  if (LIMIT.test(text)) return 'rate_limit'
  if (NETWORK.test(text)) return 'network'
  if (OVERLOADED.test(text)) return 'overloaded'
  return 'other'
}

const SENTENCES: Record<Exclude<ErrorReason, 'other' | 'interrupted'>, string> = {
  rate_limit: 'This engine’s usage limit is reached. Try again once it resets.',
  signIn: 'This engine’s sign-in expired or was refused. Sign in again to keep going.',
  network: 'Kothar lost the connection to the engine’s service. Check your connection and try again.',
  overloaded: 'The engine’s service is overloaded right now. Try again in a moment.',
  tooLong: 'This message and its context are too long for the model. Try a shorter message or fewer files.',
}
const UNKNOWN = 'The engine stopped with an error.'
// An unknown error this short, and not JSON, reads well enough as it is.
const PLAIN_ENOUGH = 160

const DAY_MS = 24 * 60 * 60 * 1000

/** When a usage limit lifts, as the sentence ends: "at 6:00 pm", "tomorrow at 9:30 am", "on Monday at 6:00 pm". */
export function resetWords(resetsAt: Date, now: Date): string {
  const time = resetsAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\b([AP])\.?M\.?/i, (_, x: string) => `${x.toLowerCase()}m`)
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((midnight(resetsAt) - midnight(now)) / DAY_MS)
  if (days <= 0) return `at ${time}`
  if (days === 1) return `tomorrow at ${time}`
  if (days < 7) return `on ${resetsAt.toLocaleDateString([], { weekday: 'long' })} at ${time}`
  return `on ${resetsAt.toLocaleDateString([], { day: 'numeric', month: 'long' })} at ${time}`
}

/**
 * What the transcript leads with for a turn's error, and whether the engine's own words fold away under it. resetsAt:
 * when the engine said its usage limit lifts; named only while it's still ahead.
 */
export function errorWords(text: string, kind?: TurnErrorKind, resetsAt?: string, now = new Date()): { sentence: string; details?: string } {
  const reason = errorReason(text, kind)
  if (reason === 'interrupted') return { sentence: text }
  const reset = reason === 'rate_limit' && resetsAt ? new Date(resetsAt) : undefined
  if (reset && reset.getTime() > now.getTime()) {
    return { sentence: `This engine’s usage limit is reached. It resets ${resetWords(reset, now)}.`, details: text }
  }
  if (reason !== 'other') return { sentence: SENTENCES[reason], details: text }
  if (text.length <= PLAIN_ENOUGH && !/[{}[\]]/.test(text)) return { sentence: text }
  return { sentence: UNKNOWN, details: text }
}
