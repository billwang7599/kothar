// @vitest-environment jsdom
// Settings → Usage: each engine that reports limits, each account's windows with a bar (Codex, which says how much is
// used) or a word (an engine that says only how close), when each resets, and a plain empty state. And the logic
// the meter shares: which window binds an account first, and what the top bar's meter shows.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { AccountLimits, EngineAccounts, EngineInfo, UsageWindow } from '@kothar/core/shared'
import { ConfirmDialog } from '../controls.tsx'
import { bindingWindow, levelOf, meterLine, meterState, openLimitReset, resetQuestion, shortReset } from '../usage-limits.ts'
import { NO_LIMIT_ENGINES, USAGE_EMPTY, UsagePage } from './usage.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const NOW = new Date(2030, 0, 7, 12, 0)
const at = (hours: number) => new Date(NOW.getTime() + hours * 3600_000).toISOString()

const RESETS = { url: 'https://claude.ai/settings/usage', name: 'Claude' }
const ENGINES: EngineInfo[] = [
  { id: 'claude-code', name: 'Claude Code', enabled: true, installed: true, signedIn: true, limits: true, limitResets: RESETS },
  { id: 'codex', name: 'Codex', enabled: true, installed: true, signedIn: true, limits: true },
  { id: 'pi', name: 'pi', enabled: true, installed: true, signedIn: true },
]
const claude: AccountLimits = {
  at: at(-0.1),
  windows: [
    { kind: 'weekly', status: 'ok', resetsAt: at(60) },
    { kind: 'short', status: 'warning', resetsAt: at(3) },
  ],
}
const codex: AccountLimits = { at: at(-2), windows: [{ kind: 'short', usedFraction: 0.42, resetsAt: at(2) }] }
const ACCOUNTS: EngineAccounts[] = [
  {
    engine: 'claude-code',
    active: 'default',
    apiKeys: true,
    accounts: [
      { id: 'default', kind: 'login', label: 'me@work.test', signedIn: true, limits: claude },
      { id: 'home', kind: 'login', label: 'me@home.test', signedIn: true },
    ],
  },
  { engine: 'codex', active: 'default', apiKeys: true, accounts: [{ id: 'default', kind: 'login', label: 'me@codex.test', signedIn: true, limits: codex }] },
  { engine: 'pi', active: 'default', apiKeys: true, accounts: [{ id: 'default', kind: 'login', signedIn: true }] },
]

function render(engines = ENGINES, accounts = ACCOUNTS) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation}>
        <MotionConfig reducedMotion="always">
          <UsagePage engines={engines} accounts={accounts} now={NOW} />
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
test('without a time given, it reads the clock and ages its words as time passes', () => {
  vi.useFakeTimers({ now: NOW })
  try {
    act(() =>
      root.render(
        <LazyMotion features={domAnimation}>
          <MotionConfig reducedMotion="always">
            <UsagePage engines={ENGINES} accounts={ACCOUNTS} />
          </MotionConfig>
        </LazyMotion>,
      ),
    )
    const updated = () => container.querySelector('#usage-claude-code [data-usage-account="default"]')!.textContent
    expect(updated()).toContain('Updated 6m ago')
    act(() => vi.advanceTimersByTime(60_000))
    expect(updated()).toContain('Updated 7m ago')
  } finally {
    vi.useRealTimers()
  }
})

const card = (engine: string, account: string) =>
  container.querySelector(`#usage-${engine} [data-usage-account="${account}"]`) as HTMLElement

test('lists only the engines that report limits, the account in use first', () => {
  render()
  const sections = [...container.querySelectorAll('section')].map((s) => s.id)
  expect(sections).toEqual(['usage-claude-code', 'usage-codex'])
  const claudeCards = [...container.querySelectorAll('#usage-claude-code [data-usage-account]')].map((c) => c.getAttribute('data-usage-account'))
  expect(claudeCards).toEqual(['default', 'home'])
  expect(card('claude-code', 'default').textContent).toContain('Active')
  // One account: no need to say which is Active.
  expect(card('codex', 'default').textContent).not.toContain('Active')
})

test("Claude Code's windows show how close they are in words, in order, with their reset, and say why there's no bar", () => {
  render()
  const rows = [...card('claude-code', 'default').querySelectorAll('[data-usage-window]')]
  expect(rows.map((r) => r.getAttribute('data-usage-window'))).toEqual(['short', 'weekly'])
  expect(rows[0]!.textContent).toContain('Current session')
  expect(rows[0]!.textContent).toContain('Getting close')
  expect(rows[0]!.textContent).toMatch(/Resets at 3:00\s?pm/i)
  expect(rows[1]!.textContent).toContain('Fine')
  expect(rows[1]!.textContent).toMatch(/Resets on \w+day at/)
  expect(container.querySelector('#usage-claude-code')!.textContent).toContain('not how much is used')
  expect(card('claude-code', 'default').textContent).toContain('Updated 6m ago')
  expect(card('claude-code', 'default').querySelector('[role="meter"]')).toBeNull()
})

test("Codex's windows get a bar with the percent used, and its section no note", async () => {
  render()
  await act(() => new Promise((done) => setTimeout(done, 100)))
  const meter = card('codex', 'default').querySelector('[role="meter"]')!
  expect(meter.getAttribute('aria-valuenow')).toBe('42')
  expect((meter.querySelector('span') as HTMLElement).style.transform).toMatch(/scaleX\(0\.42\)/)
  expect(card('codex', 'default').textContent).toContain('42%')
  expect(card('codex', 'default').textContent).toContain('Updated 2h ago')
  expect(container.querySelector('#usage-codex')!.textContent).not.toContain('not how much is used')
})

test('"Updated …" uses the shared wording ("3h ago"), never "hr" or "min"', () => {
  render()
  const words = [...container.querySelectorAll('[data-usage-account]')].map((c) => c.textContent ?? '')
  expect(words.join(' ')).toMatch(/Updated \d+[mhd] ago/)
  for (const w of words) expect(w).not.toMatch(/\d+ (hr|min|days?) ago/)
})

test('a window at 0% shows an empty bar, with no sliver', async () => {
  const zero: EngineAccounts[] = [
    { engine: 'codex', active: 'default', apiKeys: true, accounts: [{ id: 'default', kind: 'login', label: 'me@codex.test', signedIn: true, limits: { at: at(-2), windows: [{ kind: 'weekly', usedFraction: 0, resetsAt: at(90) }] } }] },
  ]
  render(ENGINES, zero)
  await act(() => new Promise((done) => setTimeout(done, 100)))
  const fill = card('codex', 'default').querySelector('[role="meter"] > span') as HTMLElement
  expect(fill.style.transform).toMatch(/scaleX\(0\)/)
  expect(card('codex', 'default').textContent).toContain('0%')
})

test('an account no chat has run on yet says so plainly, and with no engine to show, the page says why', () => {
  render()
  expect(card('claude-code', 'home').textContent).toContain(USAGE_EMPTY)
  render([ENGINES[2]!], ACCOUNTS)
  expect(container.textContent).toContain(NO_LIMIT_ENGINES)
})

test('an engine that only says its limits when asked (/usage) is listed too', () => {
  render([{ ...ENGINES[2]!, usageCommand: true }], ACCOUNTS)
  expect(container.textContent).not.toContain(NO_LIMIT_ENGINES)
})

test('a limit last spoken of before the others says when, and two models’ limits each get a row', () => {
  const windows = [
    { kind: 'short' as const, usedFraction: 0.04, resetsAt: at(3), at: at(-0.1) },
    { kind: 'weekly' as const, usedFraction: 0.92, resetsAt: at(60), at: at(-0.1) },
    { kind: 'weeklyModel' as const, label: 'Weekly, Fable', usedFraction: 0, resetsAt: at(60), at: at(-50) },
    { kind: 'weeklyModel' as const, label: 'Weekly, Other', usedFraction: 0.2, at: at(-50) },
  ]
  render(ENGINES, [{ engine: 'claude-code', active: 'default', apiKeys: true, accounts: [{ id: 'default', kind: 'login', signedIn: true, limits: { at: at(-0.1), windows } }] }])
  const rows = [...card('claude-code', 'default').querySelectorAll('[data-usage-window]')].map((r) => r.textContent!)
  expect(rows).toHaveLength(4)
  expect(rows[0]).toMatch(/4%$/)
  expect(rows[1]).toMatch(/92%$/)
  expect(rows[1]).not.toMatch(/updated/i)
  expect(rows[2]).toMatch(/^Weekly, FableResets on .+ · updated 2d ago0%$/)
  expect(rows[3]).toBe('Weekly, OtherUpdated 2d ago20%')
  expect(container.querySelector('#usage-claude-code')!.textContent).not.toContain('not how much is used')
})

describe('which window binds first', () => {
  test('reached beats close beats fine, then the most used; a reset window binds nothing', () => {
    const fine = { kind: 'short' as const, usedFraction: 0.5, resetsAt: at(2) }
    const close = { kind: 'weekly' as const, status: 'warning' as const, resetsAt: at(50) }
    const reached = { kind: 'weeklyOpus' as const, status: 'reached' as const, resetsAt: at(10) }
    const reset = { kind: 'weeklySonnet' as const, status: 'reached' as const, resetsAt: at(-1) }
    expect(bindingWindow({ at: at(0), windows: [fine, close, reached, reset] }, NOW)).toBe(reached)
    expect(bindingWindow({ at: at(0), windows: [fine, close, reset] }, NOW)).toBe(close)
    expect(bindingWindow({ at: at(0), windows: [fine, { kind: 'weekly', usedFraction: 0.7 }] }, NOW)?.kind).toBe('weekly')
    expect(bindingWindow({ at: at(0), windows: [reset] }, NOW)).toBeUndefined()
    expect(levelOf(reset, NOW)).toBe('reset')
    expect(bindingWindow(undefined, NOW)).toBeUndefined()
  })

  test('of two reached windows, the one that lifts last; 80% used counts as close', () => {
    const soon = { kind: 'short' as const, usedFraction: 1, resetsAt: at(1) }
    const later = { kind: 'weekly' as const, status: 'reached' as const, resetsAt: at(40) }
    expect(bindingWindow({ at: at(0), windows: [soon, later] }, NOW)).toBe(later)
    expect(levelOf({ kind: 'short', usedFraction: 0.8 }, NOW)).toBe('close')
    expect(levelOf({ kind: 'short', usedFraction: 0.79 }, NOW)).toBe('fine')
  })

  test('says the reset short for the composer', () => {
    expect(shortReset({ kind: 'short', resetsAt: at(3) }, NOW)).toMatch(/^Resets 3:00\s?pm$/i)
    expect(shortReset({ kind: 'short', resetsAt: at(26) }, NOW)).toMatch(/^Resets tomorrow 2:00\s?pm$/i)
    expect(shortReset({ kind: 'short' }, NOW)).toBeUndefined()
  })
})

describe("what the top bar's meter shows", () => {
  const session = { kind: 'short' as const, usedFraction: 0.3, resetsAt: at(2) }
  const limits = (...windows: UsageWindow[]) => ({ at: at(0), windows })

  test('fills for the current session and stays its normal colour while every limit is fine', () => {
    const weekly = { kind: 'weekly' as const, usedFraction: 0.7, resetsAt: at(90) }
    expect(bindingWindow(limits(session, weekly), NOW)).toBe(weekly)
    expect(meterState(limits(weekly, session), NOW)).toEqual({ window: session, red: false, reasons: [] })
  })

  test('a weekly limit that is close or reached turns it red, named as the reason, and the session keeps the fill', () => {
    const close = { kind: 'weekly' as const, usedFraction: 0.86, resetsAt: at(50) }
    expect(meterState(limits(session, close), NOW)).toEqual({ window: session, red: true, reasons: [close] })
    const reached = { kind: 'weeklyOpus' as const, status: 'reached' as const, resetsAt: at(10) }
    expect(meterState(limits(reached, close, session), NOW)).toEqual({ window: session, red: true, reasons: [close, reached] })
  })

  test('the session itself close or reached turns it red; extra usage alone does not', () => {
    const full = { kind: 'short' as const, status: 'reached' as const, resetsAt: at(2) }
    expect(meterState(limits(full), NOW)).toEqual({ window: full, red: true, reasons: [full] })
    const spend = { kind: 'spend' as const, usedFraction: 0.95 }
    expect(meterState(limits(session, spend), NOW)?.red).toBe(false)
  })

  test('with no session window, or one that has reset, whatever binds first, with the same red rule', () => {
    const weekly = { kind: 'weekly' as const, usedFraction: 0.4, resetsAt: at(90) }
    expect(meterState(limits(weekly), NOW)).toEqual({ window: weekly, red: false, reasons: [] })
    const sessionReset = { kind: 'short' as const, status: 'reached' as const, resetsAt: at(-1) }
    const close = { kind: 'weekly' as const, status: 'warning' as const, resetsAt: at(90) }
    expect(meterState(limits(sessionReset, close), NOW)).toEqual({ window: close, red: true, reasons: [close] })
    expect(meterState(limits(sessionReset), NOW)).toBeUndefined()
    expect(meterState(undefined, NOW)).toBeUndefined()
  })

  test('each limit as one short line: its name, how much, and when it resets', () => {
    expect(meterLine({ kind: 'weekly', usedFraction: 0.86, resetsAt: at(3) }, NOW)).toMatch(/^Weekly, all models: 86% · resets\s3:00\s?pm$/i)
    expect(meterLine({ kind: 'short', status: 'reached', resetsAt: at(3) }, NOW)).toMatch(/^Current session: reached · resets\s3:00\s?pm$/i)
    expect(meterLine({ kind: 'weekly', status: 'warning', resetsAt: at(72) }, NOW)).toMatch(/^Weekly, all models: getting close · resets\s\w+day\s12:00\s?pm$/i)
    expect(meterLine({ kind: 'short', status: 'ok' }, NOW)).toBe('Current session')
    // When it's from, once that's a while ago.
    expect(meterLine({ kind: 'weekly', usedFraction: 0.5, at: at(-0.9) }, NOW)).toBe('Weekly, all models: 50%')
    expect(meterLine({ kind: 'weekly', usedFraction: 0.5, at: at(-3) }, NOW)).toMatch(/^Weekly, all models: 50% · updated\s3h\sago$/)
  })
})

test("an engine whose maker offers limit resets links to where they're managed; others don't", () => {
  render()
  const link = container.querySelector<HTMLAnchorElement>('#usage-claude-code [data-limit-resets]')!
  expect(link.textContent).toBe('Manage limit resets on claude.ai')
  expect(link.href).toBe(RESETS.url)
  expect(link.target).toBe('_blank')
  expect(container.querySelector('#usage-codex [data-limit-resets]')).toBeNull()
})

describe('using a limit reset', () => {
  const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
  const press = (name: string) =>
    act(() => [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === name)!.click())

  test("asks first, and opens the maker's usage page only on yes; Kothar does nothing else there", async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    act(() => root.render(<LazyMotion features={domAnimation}><ConfirmDialog /></LazyMotion>))
    let answer!: Promise<boolean>
    act(() => void (answer = openLimitReset(RESETS)))
    expect(dialog()!.textContent).toContain(resetQuestion('Claude'))
    expect(dialog()!.textContent).toContain('limited number of free resets')
    expect(opened).not.toHaveBeenCalled()
    press('Cancel')
    expect(await answer).toBe(false)
    expect(opened).not.toHaveBeenCalled()

    act(() => void (answer = openLimitReset(RESETS)))
    press('Open usage page')
    expect(await answer).toBe(true)
    expect(opened).toHaveBeenCalledExactlyOnceWith(RESETS.url, '_blank', 'noopener,noreferrer')
    opened.mockRestore()
  })
})
