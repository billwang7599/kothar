// @vitest-environment jsdom
// Settings → Usage: each engine that reports limits, each account's windows with a bar (Codex, which says how much is
// used) or a word (Claude Code, which says only how close), when each resets, and a plain empty state. And the logic
// the meter shares: which window binds an account first.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { AccountLimits, EngineAccounts, EngineInfo } from '@kothar/core/shared'
import { bindingWindow, levelOf, shortReset } from '../usage-limits.ts'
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

const ENGINES: EngineInfo[] = [
  { id: 'claude-code', name: 'Claude Code', enabled: true, installed: true, signedIn: true, limits: true },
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
      { id: 'default', name: 'Default', kind: 'login', label: 'me@work.test', signedIn: true, limits: claude },
      { id: 'home', name: 'Home', kind: 'login', label: 'me@home.test', signedIn: true },
    ],
  },
  { engine: 'codex', active: 'default', apiKeys: true, accounts: [{ id: 'default', name: 'Default', kind: 'login', label: 'me@codex.test', signedIn: true, limits: codex }] },
  { engine: 'pi', active: 'default', apiKeys: true, accounts: [{ id: 'default', name: 'Default', kind: 'login', signedIn: true }] },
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
const card = (engine: string, account: string) =>
  container.querySelector(`#usage-${engine} [data-usage-account="${account}"]`) as HTMLElement

test('lists only the engines that report limits, the account in use first', () => {
  render()
  const sections = [...container.querySelectorAll('section')].map((s) => s.id)
  expect(sections).toEqual(['usage-claude-code', 'usage-codex'])
  const claudeCards = [...container.querySelectorAll('#usage-claude-code [data-usage-account]')].map((c) => c.getAttribute('data-usage-account'))
  expect(claudeCards).toEqual(['default', 'home'])
  expect(card('claude-code', 'default').textContent).toContain('In use')
  // One account: no need to say which is in use.
  expect(card('codex', 'default').textContent).not.toContain('In use')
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
  expect(card('claude-code', 'default').textContent).toContain('Updated 6 min ago')
  expect(card('claude-code', 'default').querySelector('[role="meter"]')).toBeNull()
})

test("Codex's windows get a bar with the percent used, and its section no note", () => {
  render()
  const meter = card('codex', 'default').querySelector('[role="meter"]')!
  expect(meter.getAttribute('aria-valuenow')).toBe('42')
  expect(card('codex', 'default').textContent).toContain('42%')
  expect(card('codex', 'default').textContent).toContain('Updated 2 hr ago')
  expect(container.querySelector('#usage-codex')!.textContent).not.toContain('not how much is used')
})

test('an account no chat has run on yet says so plainly, and with no engine to show, the page says why', () => {
  render()
  expect(card('claude-code', 'home').textContent).toContain(USAGE_EMPTY)
  render([ENGINES[2]!], ACCOUNTS)
  expect(container.textContent).toContain(NO_LIMIT_ENGINES)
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
