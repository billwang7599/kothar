// Usage limits as the UI reads them: each window's name, how close it is, and which one binds an account first. What
// the engines report (Account.limits) is in accounts/<engine>/<id>/usage.json; Settings → Usage and the meter and cost
// card in a chat's top bar all draw from here.
import type { Account, AccountLimits, UsageWindow } from '@kothar/core/shared'
import { resetWords } from './chat/error-words.ts'
import { confirm } from './controls.tsx'

/** Each kind's name, as Claude's own usage page names them, in the order Settings → Usage lists them. */
export const WINDOW_NAMES: Record<UsageWindow['kind'], string> = {
  short: 'Current session',
  weekly: 'Weekly, all models',
  weeklyOpus: 'Weekly, Opus',
  weeklySonnet: 'Weekly, Sonnet',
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
  if (window.status === 'reached' || (window.usedFraction ?? 0) >= 1) return 'reached'
  if (window.status === 'warning' || (window.usedFraction ?? 0) >= CLOSE_FRACTION) return 'close'
  return 'fine'
}

export const LEVEL_WORDS: Record<Level, string> = {
  fine: 'Fine',
  close: 'Getting close',
  reached: 'Reached',
  reset: 'Has reset',
}

/** The account's windows in the order Settings lists them. */
export const sortedWindows = (windows: readonly UsageWindow[]) =>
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
export function bindingWindow(limits: AccountLimits | undefined, now: Date): UsageWindow | undefined {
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

/**
 * The window the top bar's meter shows: the current session, which is what a user runs into from hour to hour. Another
 * window (weekly, weekly Opus or Sonnet, extra usage) takes its place only once it's getting close or reached, since
 * then it's what will stop the account; of those, the one bindingWindow puts first. With no session window that still
 * holds (an engine that reports only weekly, or a session that has reset), whatever binds first. Settings → Usage lists
 * every window.
 */
export function meterWindow(limits: AccountLimits | undefined, now: Date): UsageWindow | undefined {
  const binding = bindingWindow(limits, now)
  if (!binding) return undefined
  const level = levelOf(binding, now)
  if (binding.kind !== 'short' && (level === 'close' || level === 'reached')) return binding
  return (limits?.windows ?? []).find((w) => w.kind === 'short' && levelOf(w, now) !== 'reset') ?? binding
}

/** Each window's name as short as the top bar shows it, beside the meter, when it isn't the current session. */
export const METER_NAMES: Record<UsageWindow['kind'], string> = {
  short: 'Session',
  weekly: 'Weekly',
  weeklyOpus: 'Weekly Opus',
  weeklySonnet: 'Weekly Sonnet',
  spend: 'Extra usage',
}

/** When a window resets, as a sentence: "Resets at 3:40 pm", "Resets tomorrow at 9:00 am"; none if unknown or past. */
export function resetSentence(window: UsageWindow, now: Date): string | undefined {
  if (!window.resetsAt) return undefined
  const at = new Date(window.resetsAt)
  if (Number.isNaN(at.getTime()) || at.getTime() <= now.getTime()) return undefined
  return `Resets ${resetWords(at, now)}`
}

/** The same, short enough for the top bar: "Resets 3:40 pm", "Resets tomorrow 9:00 am". */
export const shortReset = (window: UsageWindow, now: Date) => resetSentence(window, now)?.replace(/(^Resets |\s)at /, '$1')

/** A fraction as a whole percent, never 100% before the engine says the window is full. */
export const percentOf = (fraction: number) => `${fraction >= 1 ? 100 : Math.min(99, Math.round(fraction * 100))}%`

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
