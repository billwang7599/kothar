// Claude Code's /usage read into limits, from its real output (2.1.319), and the run that asks for it.
import { describe, expect, it } from 'vitest'
import { claudeCode } from './claude-code.ts'
import { claudeUsageReport, claudeUsageResult, resetTimeOf } from './claude-usage.ts'
import { fakeMachine } from './test-machine.ts'

const SAID = [
  'You are currently using your subscription to power your Claude Code usage',
  '',
  'Current session: 30% used · resets Dec 8 at 2:40am (America/Toronto)',
  'Current week (all models): 9% used · resets Dec 9 at 1am (America/Toronto)',
  'Current week (Fable): 0% used · resets Dec 9 at 1am (America/Toronto)',
].join('\n')
// 01:00 in Toronto (EST, UTC-5), the night it was run.
const NOW = new Date('2026-12-08T06:00:00Z')

describe('reading /usage', () => {
  it('reads each limit with its percent and when it resets, and keeps the text', () => {
    const report = claudeUsageReport(SAID, NOW)
    expect(report.text).toBe(SAID)
    expect(report.limits).toEqual([
      {
        label: 'Current session',
        usedFraction: 0.3,
        resets: 'Dec 8 at 2:40am (America/Toronto)',
        resetsAt: '2026-12-08T07:40:00.000Z',
        window: { kind: 'short', usedFraction: 0.3, resetsAt: '2026-12-08T07:40:00.000Z' },
      },
      {
        label: 'Current week (all models)',
        usedFraction: 0.09,
        resets: 'Dec 9 at 1am (America/Toronto)',
        resetsAt: '2026-12-09T06:00:00.000Z',
        window: { kind: 'weekly', usedFraction: 0.09, resetsAt: '2026-12-09T06:00:00.000Z' },
      },
      {
        label: 'Current week (Fable)',
        usedFraction: 0,
        resets: 'Dec 9 at 1am (America/Toronto)',
        resetsAt: '2026-12-09T06:00:00.000Z',
        window: { kind: 'weeklyModel', label: 'Weekly, Fable', usedFraction: 0, resetsAt: '2026-12-09T06:00:00.000Z' },
      },
    ])
  })

  it('reads the lines 2.1.354 writes, with how far in the window is before the reset, and any other parts', () => {
    const said = [
      'Current session: 4% used · 15m of 5h · resets Dec 26 at 4:20pm (America/Toronto)',
      'Current week (all models): 92% used · day 4 of 7 · resets Dec 30 at 1am (America/Toronto)',
      'Current week (Fable): 0% used · resets Dec 30 at 1am (America/Toronto)',
    ]
    const now = new Date('2026-12-26T16:35:00Z')
    const windows = [
      { kind: 'short', usedFraction: 0.04, resetsAt: '2026-12-26T21:20:00.000Z' },
      { kind: 'weekly', usedFraction: 0.92, resetsAt: '2026-12-30T06:00:00.000Z' },
      { kind: 'weeklyModel', label: 'Weekly, Fable', usedFraction: 0, resetsAt: '2026-12-30T06:00:00.000Z' },
    ]
    const report = claudeUsageReport(said.join('\n'), now)
    expect(report.limits.map((l) => l.window)).toEqual(windows)
    expect(report.limits[0]!.resets).toBe('Dec 26 at 4:20pm (America/Toronto)')
    // More parts before the reset or after it, or none of them a reset.
    const more = claudeUsageReport(said.map((line) => line.replace('used ·', 'used · on pace · about 3 left ·') + ' · shared').join('\n'), now)
    expect(more.limits.map((l) => l.window)).toEqual(windows)
    expect(claudeUsageReport('Current session: 4% used · 15m of 5h', now).limits).toEqual([
      { label: 'Current session', usedFraction: 0.04, window: { kind: 'short', usedFraction: 0.04 } },
    ])
    // A sentence about usage isn't a limit.
    expect(claudeUsageReport('Subagents: 30% used by one chat', now).limits).toEqual([])
  })

  it('keeps lines it can’t read in the text only, and a limit it doesn’t track without a window', () => {
    const report = claudeUsageReport(
      `${SAID}\nCurrent week (Opus): 12% used\nExtra usage: $4.20 of $50 spent\nSomething new: 55% used · resets soon\nA line about nothing`,
      NOW,
    )
    expect(report.limits.map((l) => l.label)).toEqual([
      'Current session',
      'Current week (all models)',
      'Current week (Fable)',
      'Current week (Opus)',
      'Something new',
    ])
    expect(report.limits[3]).toEqual({ label: 'Current week (Opus)', usedFraction: 0.12, window: { kind: 'weeklyOpus', usedFraction: 0.12 } })
    // "soon" isn't a time: the engine's words stay, with no time read from them and no window.
    expect(report.limits[4]).toEqual({ label: 'Something new', usedFraction: 0.55, resets: 'soon' })
    expect(report.text).toContain('Extra usage: $4.20 of $50 spent')
  })

  it('reads no limits from text with none, such as an API-key account’s', () => {
    const text = 'You are currently using an API key. Usage limits don’t apply.'
    expect(claudeUsageReport(text, NOW)).toEqual({ limits: [], text })
  })

  it('reads reset times with a year, with no date, and with no zone', () => {
    expect(resetTimeOf('Dec 9, 2026 at 1am (UTC)', NOW)).toBe('2026-12-09T01:00:00.000Z')
    // 2:40 am Toronto is still ahead tonight; 12:30 am has passed, so it's tomorrow's.
    expect(resetTimeOf('2:40am (America/Toronto)', NOW)).toBe('2026-12-08T07:40:00.000Z')
    expect(resetTimeOf('12:30am (America/Toronto)', NOW)).toBe('2026-12-09T05:30:00.000Z')
    // A date with no year well behind now is next year's.
    expect(resetTimeOf('Jan 2 at 3pm (UTC)', NOW)).toBe('2027-01-02T15:00:00.000Z')
    expect(resetTimeOf('Dec 9 at 1am (Not/AZone)', NOW)).toBeUndefined()
    expect(resetTimeOf('whenever', NOW)).toBeUndefined()
    expect(resetTimeOf('Dec 9 at 1am', NOW)).toMatch(/^2026-12-0[89]T/)
  })

  it('throws with Claude Code’s words when it failed, or said nothing', () => {
    const failed = JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in · Please run /login' })
    expect(() => claudeUsageResult(failed, '', 1, NOW)).toThrow('Not logged in · Please run /login')
    expect(() => claudeUsageResult('', 'connect ECONNREFUSED', 1, NOW)).toThrow('connect ECONNREFUSED')
    expect(() => claudeUsageResult(JSON.stringify({ result: '' }), '', 0, NOW)).toThrow('Claude Code stopped before it finished.')
    expect(claudeUsageResult(JSON.stringify({ type: 'result', result: SAID, num_turns: 0 }), '', 0, NOW).limits).toHaveLength(3)
  })
})

describe('running /usage', () => {
  it('runs claude -p /usage on the account’s folder through the Machine, with no tools, MCP servers or settings', async () => {
    const stdout = JSON.stringify({ type: 'result', result: SAID, total_cost_usd: 0, num_turns: 0 })
    const fake = fakeMachine({ claude: { code: 0, stdout, stderr: '' } })
    const report = await claudeCode.usage!(fake.machine, { cwd: '/tmp/work', accountDir: '/garage/accounts/claude-code/a1' })
    expect(report!.limits.map((l) => l.usedFraction)).toEqual([0.3, 0.09, 0])
    const run = fake.ran.find((r) => r.command === 'claude')
    expect(run!.args.slice(0, 2)).toEqual(['-p', '/usage'])
    expect(run!.args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--no-session-persistence', '--max-turns', '1']))
    // Slash commands stay on: /usage is one.
    expect(run!.args).not.toContain('--disable-slash-commands')
    expect(run!.args).not.toContain('--model')
    expect(run!.env).toEqual({ CLAUDE_CONFIG_DIR: '/garage/accounts/claude-code/a1' })
  })
})
