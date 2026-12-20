// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { ExtensionViewer } from './extension-view.tsx'
import { usePassed } from './elapsed.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const START = Date.parse('2026-11-09T12:00:00.000Z')
let root: Root
let host: HTMLElement
let renders = 0

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  renders = 0
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const show = (view: ExtensionView) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer
          view={view}
          act={() => {
            renders++
          }}
        />
      </Tooltip.Provider>,
    ),
  )
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms))
// Leaves out the copy of each detail that's shown only in a narrow row.
const text = () => {
  const shown = host.cloneNode(true) as HTMLElement
  for (const copy of shown.querySelectorAll('[data-detail-under]')) copy.remove()
  return shown.textContent
}

test('a row’s since ticks live, without the panel being sent again', () => {
  show({
    type: 'list',
    items: [
      { key: 'web', label: 'web', since: START - 58_000 },
      { key: 'old', label: 'old', detail: 'static' },
    ],
  })
  expect(text()).toBe('web58soldstatic')
  advance(1000)
  expect(text()).toBe('web59soldstatic')
  advance(1000)
  expect(text()).toBe('web1m 0soldstatic')
  advance(3_600_000)
  expect(text()).toBe('web1h 1moldstatic')
})

test('the elapsed node ticks too, and the clock stops once nothing shows one', () => {
  show({ type: 'stack', children: [{ type: 'text', text: 'up ' }, { type: 'elapsed', since: START }] })
  expect(text()).toBe('up 0s')
  advance(5000)
  expect(text()).toBe('up 5s')
  expect(vi.getTimerCount()).toBe(1)
  show({ type: 'text', text: 'ended' })
  expect(vi.getTimerCount()).toBe(0)
  expect(renders).toBe(0)
})

test('it pauses while the window is hidden and catches up when shown', () => {
  show({ type: 'elapsed', since: START })
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(vi.getTimerCount()).toBe(0)
  advance(10_000)
  expect(text()).toBe('0s')
  visibility.mockReturnValue('visible')
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(text()).toBe('10s')
  expect(vi.getTimerCount()).toBe(1)
  visibility.mockRestore()
})

function Passed({ at }: { at: number }) {
  return <>{usePassed(at) ? 'passed' : 'ahead'}</>
}

test('a time part way through a second still counts as passed once the clock stops for it', () => {
  // Ticks land at .500 past each second; the time passes at 5.300 s, so the tick that sees it is still in that second.
  vi.setSystemTime(START + 500)
  act(() => root.render(<Passed at={START + 5300} />))
  expect(text()).toBe('ahead')
  advance(5000)
  expect(text()).toBe('passed')
  expect(vi.getTimerCount()).toBe(0)
  advance(5000)
  expect(text()).toBe('passed')
})
