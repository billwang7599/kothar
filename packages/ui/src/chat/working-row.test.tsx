// @vitest-environment jsdom
import { act } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import type { ChatView } from '../state.ts'
import { resetClockForTests } from '../elapsed.ts'
import { turnSince, WorkingRow, workingTime } from './working-row.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (over: Partial<ChatView>): ChatView => ({ id: 'c1', status: 'running', items: [], ...over }) as ChatView
const at = (ms: number) => new Date(ms).toISOString()

// Every row drawn is unmounted after its test, so none keeps listening to the shared clock (elapsed.ts): a listener
// left behind keeps the clock on a real interval, and a later fake-timer test can't move it.
const roots: Root[] = []
afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  resetClockForTests()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

test('the time reads in seconds under a minute, then as a clock: m:ss, then h:mm:ss', () => {
  expect(workingTime(0)).toBe('0s')
  expect(workingTime(12_400)).toBe('12s')
  expect(workingTime(59_999)).toBe('59s')
  expect(workingTime(60_000)).toBe('1:00')
  expect(workingTime(65_000)).toBe('1:05')
  expect(workingTime(10 * 60_000 + 9_000)).toBe('10:09')
  expect(workingTime(3_600_000 + 2 * 60_000 + 5_000)).toBe('1:02:05')
  expect(workingTime(-5)).toBe('0s')
})

test('a turn counts from the message that started it, not from a step or a message sent into it', () => {
  const entries = [
    { type: 'user.message', at: at(1_000), text: 'old' },
    { type: 'turn.started', at: at(1_500) },
    { type: 'turn.completed', at: at(2_000) },
    { type: 'user.message', at: at(10_000), text: 'go' },
    { type: 'turn.started', at: at(11_000) },
    { type: 'user.message', at: at(15_000), text: 'and this', midTurn: true },
  ]
  expect(turnSince(chat({ entries } as Partial<ChatView>))).toBe(10_000)
  // A turn a subagent's report started counts from the report.
  const report = [{ type: 'turn.completed', at: at(2_000) }, { type: 'worker.report', at: at(20_000), chatId: 'w', name: 'w', text: 'done' }]
  expect(turnSince(chat({ entries: report } as Partial<ChatView>))).toBe(20_000)
  // Only the turn's own start in the loaded log: from that.
  expect(turnSince(chat({ entries: [{ type: 'turn.started', at: at(30_000) }] } as Partial<ChatView>))).toBe(30_000)
})

test('a turn whose start isn’t loaded counts from when this window first saw it, and keeps that time', () => {
  const view = chat({ id: 'c-unseen', items: [{ kind: 'user', text: 'go' }] as ChatView['items'] })
  expect(turnSince(view, 5_000)).toBe(5_000)
  expect(turnSince(view, 9_000)).toBe(5_000)
  // The next turn starts over.
  const next = chat({ id: 'c-unseen', items: [...view.items, { kind: 'text', text: 'ok' }, { kind: 'user', text: 'again' }] as ChatView['items'] })
  expect(turnSince(next, 12_000)).toBe(12_000)
})

function draw(view: ChatView, connected = true) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => root.render(<WorkingRow chat={view} connected={connected} />))
  return { host, rerender: (next: ChatView) => act(() => root.render(<WorkingRow chat={next} connected={connected} />)) }
}

test('the row ticks on the shared clock, switches to m:ss past a minute, and draws nothing new around it', () => {
  vi.useFakeTimers({ now: 100_000 })
  const view = chat({ entries: [{ type: 'user.message', at: at(100_000 - 58_000), text: 'go' }] } as Partial<ChatView>)
  const { host } = draw(view)
  const time = () => host.querySelector('[data-working-time]')!.textContent
  expect(host.textContent).toBe('Working…58s')
  act(() => vi.advanceTimersByTime(2_000))
  expect(time()).toBe('1:00')
  act(() => vi.advanceTimersByTime(5_000))
  expect(time()).toBe('1:05')
  expect(host.querySelector('[data-working-time]')!.className).toContain('tabular-nums')
})

test('cut off from Kothar, the row keeps its room but claims nothing', () => {
  const { host } = draw(chat({}), false)
  const row = host.querySelector<HTMLElement>('[data-working]')!
  expect(row.textContent).toBe('')
  expect(row.className).toMatch(/(^| )h-\(--working-row\)( |$)/)
})

test('the row is one line tall at any text size, and a finished reply keeps the same room, so nothing spills or moves', () => {
  const css = readFileSync(join(import.meta.dirname, '..', 'styles.css'), 'utf8')
  // Its height grows with Settings → Font size; a fixed 16 px let a 20 px setting's words spill 5 px out of the row.
  expect(css).toContain('--working-row: calc(16px * var(--text-scale));')
  expect(css).toContain('--reply-end-room: calc(var(--working-row) + 10px);')
  const row = draw(chat({})).host.querySelector<HTMLElement>('[data-working]')!
  const classes = row.className.split(' ')
  expect(classes).toContain('h-(--working-row)')
  expect(classes).toContain('leading-(--working-row)')
  expect(row.getAttribute('style')).toBeNull()
})
