// Claude Code's /usage, read into Kothar's words (Adapter.usage). Run headless, `claude -p /usage` answers on its own,
// with no model call (num_turns 0, cost 0), in a result like:
//
//   You are currently using your subscription to power your Claude Code usage
//
//   Current session: 4% used · 15m of 5h · resets Dec 26 at 4:20pm (America/Toronto)
//   Current week (all models): 92% used · day 4 of 7 · resets Dec 30 at 1am (America/Toronto)
//   Current week (Fable): 0% used · resets Dec 30 at 1am (America/Toronto)
//
// Each "<name>: <n>% used" line is a limit; any other line is kept in the text only. The parts after it are told apart by
// their own words, not their place: older versions had only the reset, 2.1.354 says how far in the window is too.
import type { UsageLimit, LimitsReport, UsageWindow } from '../shared.ts'
import { engineEnded } from './exit-words.ts'

// The name, the percent, and the parts after it, when nothing but parts follows ("30% used by one chat" isn't a limit).
const LIMIT_LINE = /^\s*(.+?):\s*(\d+(?:\.\d+)?)\s*%\s*used\b(?=\s*(?:$|[·•|,-]|resets?\b))(.*)$/i
const RESET_PART = /(?:^|[·•|,-])\s*resets?\s+([^·•|]+)/i
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
// "Dec 8 at 2:40am (America/Toronto)", "Dec 9, 2026 at 1am", "2:40am (UTC)", "at 1 pm".
const RESET = /^(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?\s+)?(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*(?:\(([^)]+)\))?$/i

/** The window a limit's name is, when it's one the top bar's meter tracks. */
function windowKindOf(label: string): Pick<UsageWindow, 'kind' | 'label'> | undefined {
  if (/^current session$/i.test(label)) return { kind: 'short' }
  const week = /^current week\s*\((.+)\)$/i.exec(label)?.[1]?.trim()
  if (!week) return /^current week$/i.test(label) ? { kind: 'weekly' } : undefined
  if (/^all models$/i.test(week)) return { kind: 'weekly' }
  if (/^opus$/i.test(week)) return { kind: 'weeklyOpus' }
  if (/^sonnet$/i.test(week)) return { kind: 'weeklySonnet' }
  return { kind: 'weeklyModel', label: `Weekly, ${week}` }
}

/** How far a time zone is ahead of UTC at a moment, in ms. Throws for a zone Intl doesn't know. */
function offsetAt(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(ms))
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  const asUtc = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'))
  return asUtc - Math.floor(ms / 1000) * 1000
}

/** A wall-clock time in a zone, as a moment (ms). */
function zoned(year: number, month: number, day: number, hour: number, minute: number, timeZone: string) {
  const wall = Date.UTC(year, month, day, hour, minute)
  const first = wall - offsetAt(wall, timeZone)
  return wall - offsetAt(first, timeZone)
}

/**
 * When a reset Claude Code wrote happens (ISO), or undefined when it can't be read. A date with no year is the next
 * one from now; a time with no date is the next time it comes round. No zone: the Machine's own.
 */
export function resetTimeOf(text: string, now: Date): string | undefined {
  const match = RESET.exec(text.trim())
  if (!match) return undefined
  const [, monthName, dayText, yearText, hourText, minuteText, meridiem, zone] = match
  const timeZone = zone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone
  const hour = (Number(hourText) % 12) + (meridiem!.toLowerCase() === 'pm' ? 12 : 0)
  const minute = Number(minuteText ?? 0)
  if (hour > 23 || minute > 59) return undefined
  try {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' })
      .formatToParts(now)
      .reduce<Record<string, number>>((all, p) => ({ ...all, [p.type]: Number(p.value) }), {})
    let at: number
    if (monthName) {
      const month = MONTHS.indexOf(monthName.toLowerCase())
      const day = Number(dayText)
      if (month < 0 || day < 1 || day > 31) return undefined
      const year = yearText ? Number(yearText) : today.year!
      at = zoned(year, month, day, hour, minute, timeZone)
      // A reset is never long past: with no year given, a date well behind now is next year's.
      if (!yearText && at < now.getTime() - 24 * 3600_000) at = zoned(year + 1, month, day, hour, minute, timeZone)
    } else {
      at = zoned(today.year!, today.month! - 1, today.day!, hour, minute, timeZone)
      if (at <= now.getTime()) at = zoned(today.year!, today.month! - 1, today.day! + 1, hour, minute, timeZone)
    }
    return Number.isFinite(at) ? new Date(at).toISOString() : undefined
  } catch {
    return undefined
  }
}

/** /usage's text as a report: a limit for each line that reads as one, and the whole text. */
export function claudeUsageReport(text: string, now: Date): LimitsReport {
  const limits: UsageLimit[] = []
  for (const line of text.split('\n')) {
    const match = LIMIT_LINE.exec(line)
    if (!match) continue
    const [, label, percent, parts] = match
    const resets = RESET_PART.exec(parts!)?.[1]!.trim()
    const usedFraction = Math.max(0, Number(percent)) / 100
    const resetsAt = resets ? resetTimeOf(resets, now) : undefined
    const kind = windowKindOf(label!.trim())
    const window: UsageWindow | undefined = kind && { ...kind, usedFraction, ...(resetsAt && { resetsAt }) }
    limits.push({
      label: label!.trim(),
      usedFraction,
      ...(resets && { resets }),
      ...(resetsAt && { resetsAt }),
      ...(window && { window }),
    })
  }
  return { limits, text: text.trim() }
}

/**
 * The result of `claude -p /usage --output-format json`, as a report; throws with Claude Code's own words when it
 * failed (signed out, offline), or when it said nothing at all.
 */
export function claudeUsageResult(stdout: string, stderr: string, code: number, now: Date): LimitsReport {
  let reply: any
  try {
    reply = JSON.parse(stdout)
  } catch {}
  const result = typeof reply?.result === 'string' ? reply.result : ''
  if (code !== 0 || !reply || reply.is_error || !result.trim()) {
    throw new Error(result.trim() || stderr.trim() || engineEnded('Claude Code', code))
  }
  return claudeUsageReport(result, now)
}
