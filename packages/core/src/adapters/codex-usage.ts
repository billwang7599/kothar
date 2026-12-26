// Codex's /usage (Adapter.usage): app-server's own `account/rateLimits/read` request (codex-cli 0.174), asked of a
// short-lived app-server with no thread, so no model runs. It answers for the ChatGPT sign-in, like:
//
//   { rateLimits: { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1796760000 },
//                   secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1797100000 }, credits: … },
//     rateLimitsByLimitId: { codex: …, 'codex-spark': { limitName: 'GPT-5.5-Codex-Spark', … } } }
//
// rateLimits is the account's main limits, the same ones its sessions report (account/rateLimits/updated); each other
// bucket in rateLimitsByLimitId is a model with limits of its own.
import type { LimitsReport, UsageLimit, UsageWindow } from '../shared.ts'
import { isoOf } from '../util.ts'

const DAY_MINUTES = 24 * 60
const WEEK_MINUTES = 7 * DAY_MINUTES

const SLOTS = ['primary', 'secondary'] as const
type Slot = (typeof SLOTS)[number]

/** A window's length in words, as Codex's own status shows it: "5-hour", "Weekly", "Daily", "30-day". */
function lengthWords(minutes: number | undefined, slot: Slot) {
  if (minutes === undefined) return slot === 'primary' ? 'Session' : 'Weekly'
  if (minutes === WEEK_MINUTES) return 'Weekly'
  if (minutes === DAY_MINUTES) return 'Daily'
  if (minutes < DAY_MINUTES) return minutes % 60 ? `${minutes}-minute` : `${minutes / 60}-hour`
  return minutes % DAY_MINUTES ? `${Math.round(minutes / 60)}-hour` : `${minutes / DAY_MINUTES}-day`
}

/**
 * One of a bucket's windows, or undefined when Codex sent none: its length, how much is used (0 to 1, nothing when
 * Codex doesn't say) and when it resets. A window of a day or less is short; longer, weekly. Without a length, primary
 * is short and secondary weekly, as Codex sends them.
 */
function windowIn(snapshot: any, slot: Slot) {
  const window = snapshot?.[slot]
  if (!window || typeof window !== 'object') return undefined
  const percent = Number(window.usedPercent)
  const length = Number(window.windowDurationMins)
  const minutes = Number.isFinite(length) && length > 0 ? length : undefined
  return {
    minutes,
    short: minutes === undefined ? slot === 'primary' : minutes <= DAY_MINUTES,
    usedFraction: Number.isFinite(percent) ? Math.min(1, Math.max(0, percent / 100)) : undefined,
    resetsAt: isoOf(window.resetsAt),
  }
}

/** The rate limits a session reports (account/rateLimits/updated) as the meter's windows. */
export function usageWindowsOf(rateLimits: any): UsageWindow[] {
  const label = typeof rateLimits?.limitName === 'string' && rateLimits.limitName ? rateLimits.limitName : undefined
  return SLOTS.flatMap((slot): UsageWindow[] => {
    const window = windowIn(rateLimits, slot)
    if (!window) return []
    const { short, usedFraction, resetsAt } = window
    return [
      {
        kind: short ? 'short' : 'weekly',
        ...(usedFraction !== undefined && { usedFraction }),
        ...(usedFraction === 1 && { status: 'reached' as const }),
        ...(resetsAt && { resetsAt }),
        ...(label && { label }),
      },
    ]
  })
}

/**
 * One bucket's windows as limits. main: the account's main bucket, whose windows are the meter's short and weekly
 * ones; another bucket's weekly window is a weeklyModel one, named by its model.
 */
function limitsOf(snapshot: any, main: boolean): UsageLimit[] {
  const model = !main && typeof snapshot?.limitName === 'string' && snapshot.limitName.trim() ? snapshot.limitName.trim() : undefined
  if (!main && !model) return []
  return SLOTS.flatMap((slot) => {
    const window = windowIn(snapshot, slot)
    // A limit is a bar in the report, so one with no percentage has nothing to show.
    if (window?.usedFraction === undefined) return []
    const { minutes, short, usedFraction, resetsAt } = window
    const words = lengthWords(minutes, slot)
    const label = model ? `${model}, ${words.toLowerCase()}` : `${words} limit`
    const kind: UsageWindow['kind'] | undefined = main ? (short ? 'short' : 'weekly') : short ? undefined : 'weeklyModel'
    const tracked: UsageWindow | undefined = kind && {
      kind,
      usedFraction,
      ...(usedFraction === 1 && { status: 'reached' as const }),
      ...(resetsAt && { resetsAt }),
      ...(kind === 'weeklyModel' && { label: `Weekly, ${model}` }),
    }
    return [{ label, usedFraction, ...(resetsAt && { resetsAt }), ...(tracked && { window: tracked }) }]
  })
}

const percentText = (fraction: number) => `${Math.round(fraction * 100)}% used`
// A reset in the Full text, as people read it: "Dec 8, 2:40 PM", in the core's own time zone.
const resetText = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** What account/rateLimits/read answered, as a report: the main bucket's limits, then each other model's. */
export function codexUsageReport(result: any): LimitsReport {
  const main = result?.rateLimits
  const mainId = typeof main?.limitId === 'string' ? main.limitId : 'codex'
  const others = Object.entries(result?.rateLimitsByLimitId ?? {})
    .filter(([id]) => id !== mainId)
    .map(([, snapshot]) => snapshot)
  const limits = [...limitsOf(main, true), ...others.flatMap((snapshot) => limitsOf(snapshot, false))]
  const lines = limits.map((limit) => `${limit.label}: ${percentText(limit.usedFraction!)}${limit.resetsAt ? ` · resets ${resetText(limit.resetsAt)}` : ''}`)
  const credits = main?.credits
  if (credits?.unlimited === true) lines.push('Credits: unlimited')
  else if (credits?.hasCredits === true && typeof credits.balance === 'string' && credits.balance) lines.push(`Credits: ${credits.balance}`)
  if (typeof main?.planType === 'string' && main.planType !== 'unknown') lines.unshift(`Plan: ${main.planType}`)
  return { limits, text: lines.join('\n') }
}

/** Why Codex couldn't say, in its words; an older Codex without the request gets told so. */
export function codexUsageError(error: { code?: unknown; message?: unknown } | undefined) {
  if (error?.code === -32601) return 'This version of Codex can’t report usage. Update Codex and try again.'
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  return message || 'Codex couldn’t read your usage limits'
}
