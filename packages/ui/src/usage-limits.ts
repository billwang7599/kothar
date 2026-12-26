// Usage limits as the UI reads them: each window's name, how close it is, and which one binds an account first. What
// the engines report (Account.limits) is in accounts/<engine>/<id>/usage.json; Settings → Usage and the meter and cost
// card in a chat's top bar all draw from here.
import type { Account, AccountLimits, AccountWindow, UsageWindow } from '@kothar/core/shared'
import { agoSentence, resetWords } from '@kothar/core/shared'
import { confirm, type MeterTone } from './controls.tsx'

/** Each kind's name, as Claude's own usage page names them, in the order Settings → Usage lists them. */
export const WINDOW_NAMES: Record<UsageWindow['kind'], string> = {
  short: 'Current session',
  weekly: 'Weekly, all models',
  weeklyOpus: 'Weekly, Opus',
  weeklySonnet: 'Weekly, Sonnet',
  weeklyModel: 'Weekly, one model',
  spend: 'Extra usage',
}
const ORDER = Object.keys(WINDOW_NAMES) as UsageWindow['kind'][]

/** From this much used on, a window counts as getting close, as an engine's own warning does. */
export const CLOSE_FRACTION = 0.8

/**
 * How a window stands now: fine, close, reached, or reset (its reset time has passed since the engine last said, so
 * what it said no longer holds).
 */
export type Level = 'fine' | 'close' | 'reached' | 'reset'

export function levelOf(window: UsageWindow, now: Date): Level {
  if (window.resetsAt && Date.parse(window.resetsAt) <= now.getTime()) return 'reset'
  return limitLevel(window.usedFraction, window.status)
}

/**
 * The one rule for how close a limit is, wherever usage shows (Settings → Usage, the /usage card): reached once the
 * engine says so or it's all used, getting close from CLOSE_FRACTION on (or when the engine warns), fine otherwise.
 */
export function limitLevel(fraction: number | undefined, status?: UsageWindow['status']): Exclude<Level, 'reset'> {
  if (status === 'reached' || (fraction ?? 0) >= 1) return 'reached'
  if (status === 'warning' || (fraction ?? 0) >= CLOSE_FRACTION) return 'close'
  return 'fine'
}

/** A level's colour, for its bar (the shared Meter) and its percent: amber when getting close, red only once reached. */
export const LEVEL_TONE: Record<Level, MeterTone> = { fine: 'accent', close: 'amber', reached: 'red', reset: 'faint' }
export const LEVEL_TEXT: Record<Level, string> = { fine: 'text-muted', close: 'text-amber', reached: 'text-red', reset: 'text-muted' }

export const LEVEL_WORDS: Record<Level, string> = {
  fine: 'Fine',
  close: 'Getting close',
  reached: 'Reached',
  reset: 'Has reset',
}

/** The account's windows in the order Settings lists them. */
export const sortedWindows = (windows: readonly AccountWindow[]) =>
  windows.toSorted((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))

/** How used a window is now: the engine's fraction, none once it has reset (Kothar can't know until it says again). */
export const fractionOf = (window: UsageWindow, now: Date) =>
  levelOf(window, now) === 'reset' ? undefined : window.usedFraction

const RANK: Record<Level, number> = { reset: 0, fine: 1, close: 2, reached: 3 }

/**
 * The window that holds the account back first: the furthest along (reached, then close, then fine), then the most
 * used; among reached ones, the one that lifts last, since the account waits for it. Windows that have reset bind
 * nothing. Undefined when the account has no limits that still hold.
 */
export function bindingWindow(limits: AccountLimits | undefined, now: Date): AccountWindow | undefined {
  const live = (limits?.windows ?? []).filter((w) => levelOf(w, now) !== 'reset')
  const resetOf = (w: UsageWindow) => (w.resetsAt ? Date.parse(w.resetsAt) : 0)
  return live.toSorted((a, b) => {
    const rank = RANK[levelOf(b, now)] - RANK[levelOf(a, now)]
    if (rank) return rank
    if (levelOf(a, now) === 'reached') return resetOf(b) - resetOf(a)
    const used = (b.usedFraction ?? -1) - (a.usedFraction ?? -1)
    if (used) return used
    return ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)
  })[0]
}

/** The windows whose getting close turns the top bar's meter red: the session and the weekly ones, not extra usage. */
const WARNS: ReadonlySet<UsageWindow['kind']> = new Set(['short', 'weekly', 'weeklyOpus', 'weeklySonnet', 'weeklyModel'])

type MeterState = {
  /** The window the ring fills for: the current session, or with none that still holds, whatever binds first. */
  window: AccountWindow
  /** Whether the session or a weekly window is getting close or reached. */
  red: boolean
  /** Those windows, in the order Settings lists them: what the hover names as the reason for the red. */
  reasons: AccountWindow[]
}

/**
 * What the top bar's meter shows for one account's limits. The ring always fills for the current session, the limit a
 * user runs into from hour to hour (with no session window that still holds, such as an engine that reports only
 * weekly, for what binds first). It turns red when the session or any weekly window is getting close or reached, so a
 * weekly limit shows without taking the session's place. Undefined when no limit still holds.
 */
export function meterState(limits: AccountLimits | undefined, now: Date): MeterState | undefined {
  const live = (limits?.windows ?? []).filter((w) => levelOf(w, now) !== 'reset')
  const window = live.find((w) => w.kind === 'short') ?? bindingWindow(limits, now)
  if (!window) return undefined
  const reasons = sortedWindows(live.filter((w) => WARNS.has(w.kind) && ['close', 'reached'].includes(levelOf(w, now))))
  return { window, red: reasons.length > 0, reasons }
}

// Older than this, what an engine said about a window is shown with when it said it.
const OLD_MS = 3600_000

/** When the engine last reported on a window, once that's a while ago: "updated 3h ago". None while it's recent. */
export const oldWords = (window: AccountWindow, now: Date) =>
  window.at && now.getTime() - Date.parse(window.at) >= OLD_MS ? `updated ${agoSentence(window.at, now)}` : undefined

/**
 * One window as a short line for the meter's hover: "Weekly, all models: 86% · resets Fri 3:00 PM", "Current session:
 * reached · resets 4:10 PM". The amount is the percent when the engine says one, else how close in words. One the engine
 * hasn't spoken of for a while ends with when it did ("updated 3h ago"). The reset and that keep together (no-break
 * spaces), so a wrapped line never splits "3:00 / PM".
 */
export function meterLine(window: AccountWindow, now: Date): string {
  const fraction = fractionOf(window, now)
  const level = levelOf(window, now)
  const amount = fraction !== undefined ? percentOf(fraction) : level === 'fine' ? undefined : LEVEL_WORDS[level].toLowerCase()
  const reset = shortReset(window, now)
  const name = window.label ?? WINDOW_NAMES[window.kind]
  return [`${name}${amount ? `: ${amount}` : ''}`, ...[reset?.replace(/^Resets (on )?/, 'resets '), oldWords(window, now)].map((part) => part?.replace(/ /g, '\u00a0'))].filter(Boolean).join(' · ')
}

/** When a window resets, as a sentence: "Resets at 3:40 PM", "Resets tomorrow at 9:00 AM" (the shared time-words.ts); none if unknown or past. */
export function resetSentence(window: UsageWindow, now: Date): string | undefined {
  if (!window.resetsAt) return undefined
  const at = new Date(window.resetsAt)
  if (Number.isNaN(at.getTime()) || at.getTime() <= now.getTime()) return undefined
  return `Resets ${resetWords(at, now)}`
}

/** The same, short enough for the top bar: "Resets 3:40 PM", "Resets tomorrow 9:00 AM". */
export const shortReset = (window: UsageWindow, now: Date) => resetSentence(window, now)?.replace(/(^Resets |\s)at /, '$1')

/** A fraction as a whole percent, never 100% before the engine says the window is full. */
export const percentOf = (fraction: number) => `${fraction >= 1 ? 100 : Math.min(99, Math.round(fraction * 100))}%`

/** The smallest fill a used bar shows, so a little usage still reads as some. */
export const MIN_BAR_FILL = 0.015

/**
 * How far a limit's bar fills (0 to 1): empty whenever its percent reads 0%, so the bar never shows use the number
 * doesn't; otherwise at least a sliver, so a little usage isn't invisible.
 */
export const barFill = (fraction: number) =>
  !(fraction > 0) || percentOf(fraction) === '0%' ? 0 : Math.min(1, Math.max(fraction, MIN_BAR_FILL))

/** The account that runs a chat on this engine now, and its limits. */
export const activeAccount = (accounts: readonly Account[] | undefined, active: string | undefined) =>
  accounts?.find((a) => a.id === active)

/** What the confirm step asks before Kothar opens the page a limit reset is spent on. */
export const resetQuestion = (name: string) => `You have a limited number of free resets. Open ${name}’s usage page to use one?`

/**
 * Asks first, since a reset is spent for good, then opens the maker's usage page in the user's browser, where they
 * use the reset themselves. Kothar never clicks anything there or reads the page.
 */
export async function openLimitReset(resets: { url: string; name: string }) {
  if (!(await confirm({ text: resetQuestion(resets.name), ok: 'Open usage page' }))) return false
  window.open(resets.url, '_blank', 'noopener,noreferrer')
  return true
}
