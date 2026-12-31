// Antigravity CLI's /usage (Adapter.usage): `agy usage --json`, its own command for the Google sign-in's quota. It runs
// no turn and calls no model (num_turns 0, no tokens), and answers like (agy 1.5.23):
//
//   { status: 'SUCCESS', response: 'Gemini Models\tWeekly Limit Remaining\t0%\t2026-12-12T23:48:44Z\n',
//     command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', description: 'Models within this group: …',
//       buckets: [{ id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0,
//                   reset_time: '2026-12-12T23:48:44Z', description: 'You have hit your weekly limit, …' }] }] } } }
//
// agy says what's left; Kothar shows what's used, like every other engine. The first group is the account's main
// limits (the meter's weekly one, or its short one for a window under a day); a weekly limit in a later group is a
// weeklyModel window, named by that group.
import type { LimitsReport, UsageLimit, UsageWindow } from '../shared.ts'
import { engineEnded } from './exit-words.ts'

const SHORT_WINDOWS = /^(?:session|hourly|daily|\d+\s*-?\s*h(?:our)?s?|five[_-]?hour|5h)$/i

const windowWords = (window: string) => {
  if (/^weekly$/i.test(window)) return 'weekly'
  if (/^daily$/i.test(window)) return 'daily'
  return window.replace(/[_-]+/g, ' ').trim().toLowerCase()
}

function limitsOf(group: any, main: boolean): UsageLimit[] {
  const name = typeof group?.name === 'string' && group.name.trim() ? group.name.trim() : undefined
  const buckets = Array.isArray(group?.buckets) ? group.buckets : []
  return buckets.flatMap((bucket: any): UsageLimit[] => {
    const remaining = Number(bucket?.remaining_fraction)
    const usedFraction = Number.isFinite(remaining) ? Math.min(1, Math.max(0, 1 - remaining)) : undefined
    const window = typeof bucket?.window === 'string' ? bucket.window : ''
    const words = window ? windowWords(window) : ''
    const label = [name, words].filter(Boolean).join(', ') || String(bucket?.name ?? 'Limit')
    const reset = typeof bucket?.reset_time === 'string' ? new Date(bucket.reset_time) : undefined
    const resetsAt = reset && !Number.isNaN(reset.getTime()) ? reset.toISOString() : undefined
    const short = SHORT_WINDOWS.test(window)
    const weekly = /^weekly$/i.test(window)
    const kind: UsageWindow['kind'] | undefined = main ? (short ? 'short' : weekly ? 'weekly' : undefined) : weekly && name ? 'weeklyModel' : undefined
    const tracked: UsageWindow | undefined =
      kind && usedFraction !== undefined
        ? {
            kind,
            usedFraction,
            ...(usedFraction >= 1 && { status: 'reached' as const }),
            ...(resetsAt && { resetsAt }),
            ...(kind === 'weeklyModel' && { label: `Weekly, ${name}` }),
          }
        : undefined
    return [
      {
        label: label.charAt(0).toUpperCase() + label.slice(1),
        ...(usedFraction !== undefined && { usedFraction }),
        ...(resetsAt && { resetsAt }),
        ...(tracked && { window: tracked }),
      },
    ]
  })
}

/**
 * The output of `agy usage --json` as a report; throws with agy's own words when it failed (signed out, offline), or
 * when it said nothing that reads.
 */
export function antigravityUsageResult(stdout: string, stderr: string, code: number): LimitsReport {
  let reply: any
  try {
    reply = JSON.parse(stdout.trim().split('\n').at(-1) ?? '')
  } catch {}
  const response = typeof reply?.response === 'string' ? reply.response.trim() : ''
  const groups = reply?.command?.data?.groups
  if (code !== 0 || !reply || (reply.status && reply.status !== 'SUCCESS') || !Array.isArray(groups)) {
    const said = typeof reply?.error === 'string' ? reply.error : typeof reply?.error?.message === 'string' ? reply.error.message : ''
    throw new Error(said.trim() || response || stderr.trim().split('\n').at(-1) || engineEnded('Antigravity CLI', code))
  }
  const limits = groups.flatMap((group: any, index: number) => limitsOf(group, index === 0))
  // agy's text says what's left ("0%" remaining); the descriptions say it in words.
  const notes = groups.flatMap((group: any) =>
    (Array.isArray(group?.buckets) ? group.buckets : []).flatMap((b: any) => (typeof b?.description === 'string' && b.description ? [b.description] : [])),
  )
  return { limits, text: [response, ...notes].filter(Boolean).join('\n\n') }
}
