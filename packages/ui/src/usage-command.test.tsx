// @vitest-environment jsdom
// /usage in the window: offered by `/` on every engine, a card while it's checked and once it's said,
// and the top bar's ring red for any weekly limit it read that's close.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { EngineInfo, LimitsReport } from '@kothar/core/shared'
import { Composer } from './chat/composer.tsx'
import { engineCommands } from './chat/slash-skills.tsx'
import { UsageCard, resetLine } from './chat/usage-card.tsx'
import { initialState, reduce, type ChatView, type Item, type modelMenu } from './state.ts'
import { barFill, CLOSE_FRACTION, LEVEL_TEXT, LEVEL_TONE, limitLevel, MIN_BAR_FILL, meterState } from './usage-limits.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const draw = (node: ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const hours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString()
const REPORT: LimitsReport = {
  text: 'You are currently using your subscription\n\nCurrent session: 30% used · resets …\nCurrent week (all models): 86% used · resets …',
  limits: [
    { label: 'Current session', usedFraction: 0.3, resets: 'Dec 8 at 2:40am', resetsAt: hours(2) },
    { label: 'Current week (all models)', usedFraction: 0.86, resets: 'Dec 9 at 1am', resetsAt: hours(30) },
    { label: 'Something new', usedFraction: 0.1, resets: 'soon' },
  ],
}

const MENU = { value: undefined, choices: [], levels: [], thinking: undefined, runnable: true } as unknown as ReturnType<typeof modelMenu>
const CHAT = { id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle', items: [], draft: '', queue: [] } as unknown as ChatView
const ENGINE: EngineInfo = { id: 'fake', enabled: true, installed: true, signedIn: true }

function composer(engine: EngineInfo) {
  const submit = vi.fn((_text: string, _steer?: boolean) => true)
  draw(
    <Composer
      chat={CHAT}
      connected
      pending={[]}
      unattach={() => {}}
      attach={async () => {}}
      canSend
      canQueue={false}
      canChange
      steers={false}
      questionWaits={false}
      menu={MENU}
      setModel={() => {}}
      stop={() => {}}
      submit={submit}
      interrupt={() => {}}
      commands={engineCommands(engine)}
    />,
  )
  return submit
}
const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!
const rows = () => [...container.querySelectorAll('[role="listbox"] [role="option"]')].map((o) => o.textContent)
function type(text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box().setSelectionRange(text.length, text.length)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (key: string) => act(() => void box().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))

test('`/` offers /usage on every engine, saying what it shows, and picking it then Enter sends it', () => {
  composer(ENGINE)
  type('/us')
  expect(rows()).toEqual(['/usageWhat this chat has used'])
  const submit = composer({ ...ENGINE, usageCommand: true })
  type('/us')
  expect(rows()).toEqual(["/usageYour plan's usage limits"])
  press('Enter')
  expect(box().value).toBe('/usage ')
  press('Enter')
  expect(submit).toHaveBeenCalledWith('/usage ', false)
  // The same list each time, so the memoized box isn't redrawn for it.
  expect(engineCommands({ ...ENGINE, usageCommand: true })).toBe(engineCommands({ ...ENGINE, usageCommand: true }))
  expect(engineCommands(ENGINE)).toBe(engineCommands({ ...ENGINE }))
  expect(engineCommands(undefined)).toEqual([])
})

const card = (item: Partial<Extract<Item, { kind: 'usage' }>>) => draw(<UsageCard item={{ kind: 'usage', engine: 'fake', ...item }} />)
const limitRows = () => [...container.querySelectorAll('[data-usage-limit]')]

test('the card lists each limit with its percent, a bar and when it resets, and keeps the full text', () => {
  card({ engineName: 'Claude Code', accountName: 'me@example.com', report: REPORT, entry: 4 })
  expect(container.querySelector('header')!.textContent).toContain('Claude Code · me@example.com')
  expect(limitRows().map((r) => r.querySelector('[data-usage-percent]')?.textContent)).toEqual(['30%', '86%', '10%'])
  expect(limitRows()[0]!.textContent).toMatch(/^Current session30%Resets (at|tomorrow at) /)
  // 86% is getting close: amber, as Settings → Usage shows it; red only once a limit is reached.
  expect(limitRows()[1]!.querySelector('[data-usage-percent]')!.className).toContain('text-amber')
  expect(limitRows()[1]!.querySelector('[data-usage-percent]')!.className).not.toContain('text-red')
  expect(limitRows()[0]!.querySelector('[data-usage-percent]')!.className).toContain('text-muted')
  // A reset Kothar couldn't read keeps the engine's words.
  expect(limitRows()[2]!.textContent).toContain('Resets soon')
  expect(container.querySelector('pre')).toBeNull()
  const toggle = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Full text')!
  act(() => toggle.click())
  expect(container.querySelector('pre')!.textContent).toBe(REPORT.text)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
})

test('the card says it is checking, says why it failed, or shows the text when no limit was read', () => {
  card({ checking: true })
  expect(container.querySelector('[data-usage-card]')!.getAttribute('aria-busy')).toBe('true')
  expect(container.textContent).toContain('Checking your plan')
  card({ error: 'Not logged in · Please run /login' })
  expect(container.querySelector('[role="status"]')!.textContent).toBe("Couldn't check usage: Not logged in · Please run /login")
  card({ report: { limits: [], text: 'You are currently using an API key.' } })
  expect(limitRows()).toEqual([])
  expect(container.textContent).toContain('You are currently using an API key.')
})

const USED = { inputTokens: 11_000, outputTokens: 1_400, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.042, turns: 3, calls: 0, unpriced: 0 }

test('an engine with no limits gets one line saying so, and what the chat had used', () => {
  card({ engineName: 'OpenCode', noLimits: 'engine', used: USED })
  expect(container.querySelector('[data-usage-none]')!.textContent).toBe("OpenCode doesn't report usage limits.")
  expect(container.querySelector('[data-usage-used]')!.textContent).toBe('This chat12k tokensCost$0.042')
  expect(limitRows()).toEqual([])
  expect(container.querySelector('[role="status"]')).toBeNull()
  // An API key on an engine that has limits for a sign-in; nothing used yet shows no totals.
  card({ engineName: 'Codex', noLimits: 'account' })
  expect(container.querySelector('[data-usage-none]')!.textContent).toBe("Codex doesn't report usage limits for this account.")
  expect(container.querySelector('[data-usage-used]')).toBeNull()
  card({ noLimits: 'engine', used: { ...USED, costUsd: 0 } })
  expect(container.textContent).toContain("This engine doesn't report usage limits.")
  expect(container.querySelector('[data-usage-used]')!.textContent).toBe('This chat12k tokens')
})

test('a limit at 0% draws no fill; a little use still shows a sliver', async () => {
  expect(barFill(0)).toBe(0)
  expect(barFill(0.004)).toBe(0) // reads 0%, so the bar agrees
  expect(barFill(-0.1)).toBe(0)
  expect(barFill(Number.NaN)).toBe(0)
  expect(barFill(0.006)).toBe(MIN_BAR_FILL) // reads 1%
  expect(barFill(0.3)).toBe(0.3)
  expect(barFill(1.4)).toBe(1)
  // Reduce Motion lands each bar on its fill at once, so what's checked is where it ends up.
  const limits = [
    { label: 'Current week (Fable)', usedFraction: 0 },
    { label: 'Current session', usedFraction: 0.3 },
  ]
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig reducedMotion="always">
          <UsageCard item={{ kind: 'usage', engine: 'fake', report: { limits, text: '' } }} />
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  await act(() => new Promise((done) => setTimeout(done, 100)))
  const fill = (row: Element) => (row.querySelector('[data-meter] > span') as HTMLElement).style.transform
  expect(fill(limitRows()[0]!)).toMatch(/scaleX\(0\)/)
  expect(fill(limitRows()[1]!)).toMatch(/scaleX\(0\.3\)/)
})

test('one rule colours a limit everywhere: amber from getting close, red only once reached', () => {
  expect(CLOSE_FRACTION).toBe(0.8)
  expect(limitLevel(undefined)).toBe('fine')
  expect(limitLevel(0.79)).toBe('fine')
  expect(limitLevel(0.8)).toBe('close')
  expect(limitLevel(0.86)).toBe('close')
  expect(limitLevel(0.99)).toBe('close')
  expect(limitLevel(1)).toBe('reached')
  expect(limitLevel(0.2, 'warning')).toBe('close')
  expect(limitLevel(0.5, 'reached')).toBe('reached')
  expect([LEVEL_TONE.fine, LEVEL_TONE.close, LEVEL_TONE.reached]).toEqual(['accent', 'amber', 'red'])
  expect([LEVEL_TEXT.fine, LEVEL_TEXT.close, LEVEL_TEXT.reached]).toEqual(['text-muted', 'text-amber', 'text-red'])
})

test('a past reset reads as reset', () => {
  expect(resetLine({ label: 'x', resetsAt: hours(-1) }, new Date())).toBe('Has reset')
  expect(resetLine({ label: 'x' }, new Date())).toBeUndefined()
})

test('the chat shows a checking card until the report arrives, and drops it if none does', () => {
  let state = reduce(initialState, { type: 'chat.added', chat: { ...CHAT, entries: [] } as never })
  const items = () => state.chats.find((c) => c.id === 'c1')!.items
  state = reduce(state, { type: 'chat.usageCheck', chatId: 'c1', checking: true })
  expect(items()).toEqual([{ kind: 'usage', engine: 'fake', checking: true }])
  state = reduce(state, {
    type: 'chat.entry',
    chatId: 'c1',
    entry: { at: hours(0), type: 'usage.report', engine: 'fake', engineName: 'Claude Code', account: 'a', accountName: 'me@example.com', report: REPORT },
  })
  state = reduce(state, { type: 'chat.usageCheck', chatId: 'c1', checking: false })
  expect(items()).toEqual([{ kind: 'usage', engine: 'fake', engineName: 'Claude Code', accountName: 'me@example.com', report: REPORT, entry: 0 }])
  state = reduce(state, { type: 'chat.usageCheck', chatId: 'c1', checking: true })
  state = reduce(state, { type: 'chat.usageCheck', chatId: 'c1', checking: false })
  expect(items()).toHaveLength(1)
})

test("the ring turns red for a model's weekly limit that's close, and still fills for the session", () => {
  const limits = {
    at: hours(0),
    windows: [
      { kind: 'short' as const, usedFraction: 0.3, resetsAt: hours(2) },
      { kind: 'weeklyModel' as const, label: 'Weekly, Fable', usedFraction: 0.9, resetsAt: hours(30) },
    ],
  }
  const state = meterState(limits, new Date())!
  expect(state.window.kind).toBe('short')
  expect(state.red).toBe(true)
  expect(state.reasons.map((w) => w.label)).toEqual(['Weekly, Fable'])
})
