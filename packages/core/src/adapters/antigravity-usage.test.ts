// Antigravity CLI's /usage: `agy usage --json`, read into Kothar's limits. The answer is agy 1.5.23's, as it said on a
// real Google sign-in.
import { describe, expect, it } from 'vitest'
import { antigravity } from './antigravity.ts'
import { antigravityUsageResult } from './antigravity-usage.ts'
import { fakeMachine } from './test-machine.ts'

const REAL = JSON.stringify({
  conversation_id: '',
  status: 'SUCCESS',
  response: 'Gemini Models\tWeekly Limit Remaining\t0%\t2026-12-12T23:48:44Z\n',
  duration_seconds: 0,
  num_turns: 0,
  usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
  command: {
    name: 'usage',
    data: {
      description: 'Within each group, models share a weekly limit.',
      groups: [
        {
          name: 'Gemini Models',
          description: 'Models within this group: Gemini 4 Hydrogen',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              description: 'You have hit your weekly limit, it refreshes in 4 days, 8 hours.',
              window: 'weekly',
              remaining_fraction: 0,
              reset_time: '2026-12-12T23:48:44Z',
            },
          ],
        },
      ],
    },
  },
})

describe('Antigravity CLI /usage', () => {
  it('reads what’s left as what’s used, the first group as the meter’s window', () => {
    const report = antigravityUsageResult(REAL + '\n', '', 0)
    expect(report.limits).toEqual([
      {
        label: 'Gemini Models, weekly',
        usedFraction: 1,
        resetsAt: '2026-12-12T23:48:44.000Z',
        window: { kind: 'weekly', usedFraction: 1, status: 'reached', resetsAt: '2026-12-12T23:48:44.000Z' },
      },
    ])
    expect(report.text).toContain('Weekly Limit Remaining')
    expect(report.text).toContain('You have hit your weekly limit')
  })

  it('reads a short window, and a later group’s weekly limit as that group’s own', () => {
    const reply = {
      status: 'SUCCESS',
      response: '',
      command: {
        data: {
          groups: [
            { name: 'Gemini Models', buckets: [{ window: 'five_hour', remaining_fraction: 0.75 }, { window: 'weekly', remaining_fraction: 0.4 }] },
            { name: 'Claude Models', buckets: [{ window: 'weekly', remaining_fraction: 0.9 }, { window: 'monthly', remaining_fraction: 0.5 }] },
          ],
        },
      },
    }
    const limits = antigravityUsageResult(JSON.stringify(reply), '', 0).limits
    expect(limits.map((l) => [l.label, l.usedFraction, l.window?.kind, l.window?.label])).toEqual([
      ['Gemini Models, five hour', 0.25, 'short', undefined],
      ['Gemini Models, weekly', 0.6, 'weekly', undefined],
      ['Claude Models, weekly', expect.closeTo(0.1), 'weeklyModel', 'Weekly, Claude Models'],
      ['Claude Models, monthly', 0.5, undefined, undefined],
    ])
  })

  it('throws with agy’s words when it fails', () => {
    expect(() => antigravityUsageResult('', 'Not signed in. Run agy to sign in.\n', 1)).toThrow('Not signed in. Run agy to sign in.')
    expect(() => antigravityUsageResult(JSON.stringify({ status: 'ERROR', error: 'quota service unavailable' }), '', 0)).toThrow(
      'quota service unavailable',
    )
    expect(() => antigravityUsageResult('not json', '', 0)).toThrow(/stopped before it finished|not json/)
  })

  it('runs agy usage --json in the chat’s folder, and nothing for an API key', async () => {
    const fake = fakeMachine({ 'agy usage --json': { code: 0, stdout: REAL, stderr: '' } })
    const report = await antigravity.usage!(fake.machine, { cwd: '/work' })
    expect(report!.limits).toHaveLength(1)
    expect(fake.ran).toMatchObject([{ command: 'agy', args: ['usage', '--json'] }])
    const keyed = fakeMachine()
    expect(await antigravity.usage!(keyed.machine, { cwd: '/work', apiKey: 'key' })).toBeUndefined()
    expect(keyed.ran).toEqual([])
  })
})
