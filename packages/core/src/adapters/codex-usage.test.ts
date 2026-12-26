// Codex's /usage: app-server's account/rateLimits/read, asked of a short-lived app-server with no thread, read into
// Kothar's limits. The shapes follow codex-cli 0.174's schema (app-server generate-json-schema).
import { describe, expect, it, vi } from 'vitest'
import { codex } from './codex.ts'
import { codexUsageError, codexUsageReport, usageWindowsOf } from './codex-usage.ts'
import { fakeMachine } from './test-machine.ts'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const at = (iso: string) => Date.parse(iso) / 1000

const RESULT = {
  rateLimits: {
    limitId: 'codex',
    planType: 'plus',
    primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: at('2099-01-01T05:00:00Z') },
    secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: at('2099-01-05T00:00:00Z') },
    credits: { hasCredits: true, unlimited: false, balance: '42' },
  },
  rateLimitsByLimitId: {
    codex: { limitId: 'codex' },
    spark: {
      limitId: 'spark',
      limitName: 'GPT-5.5-Codex-Spark',
      primary: { usedPercent: 3, windowDurationMins: 300 },
      secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: at('2099-01-06T00:00:00Z') },
    },
    nameless: { limitId: 'nameless', primary: { usedPercent: 9 } },
  },
}

describe('the windows a session reports', () => {
  it('reads window lengths, and sends no usage for empty windows', () => {
    expect(usageWindowsOf({ primary: null, secondary: null })).toEqual([])
    expect(usageWindowsOf({ primary: { usedPercent: 140, windowDurationMins: 10080 } })).toEqual([
      { kind: 'weekly', usedFraction: 1, status: 'reached' },
    ])
    expect(usageWindowsOf({ secondary: { usedPercent: 3 } })).toEqual([{ kind: 'weekly', usedFraction: 0.03 }])
  })

  it('keeps a window with no percentage for its reset, which the /usage report leaves out', () => {
    const rateLimits = { primary: { windowDurationMins: 300, resetsAt: at('2099-01-01T05:00:00Z') } }
    expect(usageWindowsOf(rateLimits)).toEqual([{ kind: 'short', resetsAt: '2099-01-01T05:00:00.000Z' }])
    expect(codexUsageReport({ rateLimits }).limits).toEqual([])
  })

  it('names the windows of a bucket with a name as Codex does', () => {
    expect(usageWindowsOf({ limitName: 'Spark', primary: { usedPercent: 5 } })).toEqual([{ kind: 'short', usedFraction: 0.05, label: 'Spark' }])
  })
})

describe('Codex /usage', () => {
  it('reads the main limits as the meter’s windows, and another model’s weekly one as its own', () => {
    const report = codexUsageReport(RESULT)
    expect(report.limits).toEqual([
      {
        label: '5-hour limit',
        usedFraction: 0.12,
        resetsAt: '2099-01-01T05:00:00.000Z',
        window: { kind: 'short', usedFraction: 0.12, resetsAt: '2099-01-01T05:00:00.000Z' },
      },
      {
        label: 'Weekly limit',
        usedFraction: 1,
        resetsAt: '2099-01-05T00:00:00.000Z',
        window: { kind: 'weekly', usedFraction: 1, status: 'reached', resetsAt: '2099-01-05T00:00:00.000Z' },
      },
      { label: 'GPT-5.5-Codex-Spark, 5-hour', usedFraction: 0.03 },
      {
        label: 'GPT-5.5-Codex-Spark, weekly',
        usedFraction: 0.5,
        resetsAt: '2099-01-06T00:00:00.000Z',
        window: { kind: 'weeklyModel', label: 'Weekly, GPT-5.5-Codex-Spark', usedFraction: 0.5, resetsAt: '2099-01-06T00:00:00.000Z' },
      },
    ])
    expect(report.text.split('\n')[0]).toBe('Plan: plus')
    expect(report.text).toContain('5-hour limit: 12% used · resets ')
    expect(report.text).toContain('Credits: 42')
  })

  it('reads an answer with no windows as no limits, and keeps the older single-bucket shape', () => {
    expect(codexUsageReport({ rateLimits: {} })).toEqual({ limits: [], text: '' })
    expect(codexUsageReport({ rateLimits: { primary: { usedPercent: 40 } } }).limits).toEqual([
      { label: 'Session limit', usedFraction: 0.4, window: { kind: 'short', usedFraction: 0.4 } },
    ])
  })

  it('says why in Codex’s words, and tells an older Codex to update', () => {
    expect(codexUsageError({ code: -32600, message: 'codex account authentication required to read rate limits' })).toBe(
      'codex account authentication required to read rate limits',
    )
    expect(codexUsageError({ code: -32601, message: 'unknown method' })).toMatch(/Update Codex/)
  })

  it('asks a short-lived app-server on the account’s login, with no thread, then closes it', async () => {
    const fake = fakeMachine()
    const asking = codex.usage!(fake.machine, { cwd: '/work', accountDir: '/acc' })
    await tick()
    expect(fake.spawned[0]).toMatchObject({ command: '/bin/sh', cwd: '/work' })
    expect(fake.spawned[0]!.args.slice(2)).toEqual(['codex', 'app-server'])
    expect(fake.spawned[0]!.env).toMatchObject({ KOTHAR_CODEX_LOGIN: '/acc' })
    expect(fake.sent()).toEqual([{ id: 1, method: 'initialize', params: expect.anything() }])
    fake.stdout(JSON.stringify({ id: 1, result: {} }) + '\n')
    expect(fake.sent().slice(1)).toEqual([{ method: 'initialized' }, { id: 2, method: 'account/rateLimits/read', params: null }])
    expect(fake.sent().some((m) => /^thread|^turn/.test(m.method ?? ''))).toBe(false)
    fake.stdout(JSON.stringify({ method: 'remoteControl/status/changed', params: {} }) + '\n')
    fake.stdout(JSON.stringify({ id: 2, result: RESULT }) + '\n')
    expect((await asking)!.limits).toHaveLength(4)
    expect(fake.state).toEqual({ stdinClosed: true, killed: true })
  })

  it('rejects with Codex’s words when signed out, and asks nothing for an API key', async () => {
    const fake = fakeMachine()
    const asking = codex.usage!(fake.machine, { cwd: '/work' })
    await tick()
    fake.stdout(JSON.stringify({ id: 1, result: {} }) + '\n')
    fake.stdout(JSON.stringify({ id: 2, error: { code: -32600, message: 'codex account authentication required to read rate limits' } }) + '\n')
    await expect(asking).rejects.toThrow('codex account authentication required to read rate limits')

    const keyed = fakeMachine()
    expect(await codex.usage!(keyed.machine, { cwd: '/work', apiKey: 'sk-test' })).toBeUndefined()
    expect(keyed.spawned).toEqual([])
  })

  it('rejects when Codex says nothing for 30 seconds', async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeMachine()
      const asking = codex.usage!(fake.machine, { cwd: '/work' })
      const failed = expect(asking).rejects.toThrow('Codex didn’t answer in time')
      await vi.advanceTimersByTimeAsync(29_999)
      expect(fake.state).toEqual({ stdinClosed: false, killed: false })
      await vi.advanceTimersByTimeAsync(1)
      await failed
      expect(fake.state).toEqual({ stdinClosed: true, killed: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects when Codex exits before it answers', async () => {
    const fake = fakeMachine()
    const asking = codex.usage!(fake.machine, { cwd: '/work' })
    await tick()
    fake.exit(1, 'error: something broke\n')
    await expect(asking).rejects.toThrow('error: something broke')
  })
})
