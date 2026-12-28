// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { until } from '@kothar/core/test-wait'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import { stubResizeObserver } from './test-layout.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (node: React.ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>{node}</MotionConfig>
      </LazyMotion>,
    ),
  )

// jsdom has no layout: give each row a place, as offsetTop and offsetHeight would.
function place(rows: HTMLElement[], list: HTMLElement) {
  rows.forEach((row, i) => {
    Object.defineProperties(row, {
      offsetTop: { configurable: true, get: () => i * 28 },
      offsetLeft: { configurable: true, get: () => 0 },
      offsetHeight: { configurable: true, get: () => 28 },
      offsetWidth: { configurable: true, get: () => 200 },
      offsetParent: { configurable: true, get: () => list },
    })
  })
}

const pointer = (type: string, target: Element, pointerType = 'mouse') => {
  const event = new MouseEvent(type, { bubbles: type !== 'pointerleave' })
  Object.assign(event, { pointerType })
  act(() => void target.dispatchEvent(event))
}
const wash = () => host.querySelector<HTMLElement>('[aria-hidden="true"].pointer-events-none')!
const shown = () => wash().hasAttribute('data-glide-wash')

test('one wash per list follows the pointer from row to row, hides over a heading and goes when it leaves', () => {
  draw(
    <ul className="relative isolate">
      <HoverGlide />
      <li {...GLIDE_ROW}>One</li>
      <li {...GLIDE_ROW}>
        <span>Two</span>
      </li>
      <li>Heading</li>
      <li {...GLIDE_ROW}>Three</li>
    </ul>,
  )
  const list = host.querySelector('ul')!
  const rows = [...list.querySelectorAll<HTMLElement>('li')]
  place(rows, list)
  expect(host.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1)
  expect(shown()).toBe(false)

  pointer('pointerover', rows[0]!)
  expect(shown()).toBe(true)
  // Over the row's own children too: the row is what counts.
  pointer('pointerover', rows[1]!.querySelector('span')!)
  expect(shown()).toBe(true)
  expect(wash().dataset.glideTo).toBe('0 28 200 28')
  // The list's own gap between rows keeps it where it is.
  pointer('pointerover', list)
  expect(shown()).toBe(true)
  // Something in the list that isn't a row (a heading) hides it.
  pointer('pointerover', rows[2]!)
  expect(shown()).toBe(false)
  pointer('pointerover', rows[3]!)
  expect(shown()).toBe(true)
  pointer('pointerleave', list)
  expect(shown()).toBe(false)
})

// Left invisible where the last row was, it held a searched list open, scrolled down to nothing.
test('once faded out, the wash takes no room in the list, and lights again where the pointer comes back', async () => {
  draw(
    <ul className="relative isolate">
      <HoverGlide />
      <li {...GLIDE_ROW}>One</li>
      <li {...GLIDE_ROW}>Two</li>
    </ul>,
  )
  const list = host.querySelector('ul')!
  const rows = [...list.querySelectorAll<HTMLElement>('li')]
  place(rows, list)
  pointer('pointerover', rows[1]!)
  pointer('pointerleave', list)
  const settles = (what: string, done: () => boolean) => until(async () => (await act(async () => {}), done()), { what })
  await settles('the hidden wash to give up its room', () => wash().dataset.glideTo === '0 0 0 0' && wash().style.height === '0px')
  pointer('pointerover', rows[1]!)
  expect(shown()).toBe(true)
  expect(wash().dataset.glideTo).toBe('0 28 200 28')
  await settles('the wash to be drawn there', () => wash().style.height === '28px')
})

test('the wash stays on its row while rows above it fold away, and goes with a row that leaves', async () => {
  const layout = stubResizeObserver()
  const list = (names: string[]) => (
    <ul className="relative isolate">
      <HoverGlide />
      {names.map((name) => (
        <li key={name} {...GLIDE_ROW}>
          {name}
        </li>
      ))}
    </ul>
  )
  draw(list(['One', 'Two', 'Three']))
  const ul = host.querySelector('ul')!
  const rows = [...ul.querySelectorAll<HTMLElement>('li')]
  // The first row's height; the rows under it follow it.
  let first = 28
  let reads = 0
  rows.forEach((row, i) =>
    Object.defineProperties(row, {
      offsetTop: { configurable: true, get: () => (reads++, i ? first + (i - 1) * 28 : 0) },
      offsetLeft: { configurable: true, get: () => 0 },
      offsetHeight: { configurable: true, get: () => (i ? 28 : first) },
      offsetWidth: { configurable: true, get: () => 200 },
      offsetParent: { configurable: true, get: () => ul },
    }),
  )
  pointer('pointerover', rows[1]!)
  expect(wash().dataset.glideTo).toBe('0 28 200 28')
  await act(layout)
  reads = 0
  // Nothing changes size: nothing is read.
  await act(layout)
  expect(reads).toBe(0)
  // One archived: it folds away with the pointer still.
  first = 10
  await act(layout)
  expect(wash().dataset.glideTo).toBe('0 10 200 28')
  first = 0
  draw(list(['Two', 'Three']))
  await act(layout)
  expect(wash().dataset.glideTo).toBe('0 0 200 28')
  expect(shown()).toBe(true)

  draw(list(['Three']))
  await act(layout)
  expect(shown()).toBe(false)
  vi.unstubAllGlobals()
})

test('touch and pen never show it', () => {
  draw(
    <div className="relative isolate">
      <HoverGlide />
      <button {...GLIDE_ROW}>One</button>
    </div>,
  )
  pointer('pointerover', host.querySelector('button')!, 'touch')
  expect(shown()).toBe(false)
})

test("a nested list's rows belong to its own wash, not the outer one's", () => {
  draw(
    <nav className="relative isolate" data-outer>
      <HoverGlide />
      <div className="relative isolate" data-inner>
        <HoverGlide />
        <button {...GLIDE_ROW}>Launcher</button>
      </div>
      <div {...GLIDE_ROW}>Space</div>
    </nav>,
  )
  const [outer, inner] = [...host.querySelectorAll<HTMLElement>('.pointer-events-none')]
  pointer('pointerover', host.querySelector('button')!)
  expect(inner!.hasAttribute('data-glide-wash')).toBe(true)
  expect(outer!.hasAttribute('data-glide-wash')).toBe(false)
})

test('follow: the wash sits under the selected row, wherever keys or the pointer move the selection', async () => {
  let move: (to: number) => void = () => {}
  function List() {
    const [at, setAt] = useState(0)
    move = setAt
    return (
      <ul className="relative isolate" role="listbox">
        <HoverGlide follow='[aria-selected="true"]' className="bg-raised" />
        {['a', 'b', 'c'].map((name, i) => (
          <li key={name} role="option" aria-selected={i === at} {...GLIDE_ROW}>
            {name}
          </li>
        ))}
      </ul>
    )
  }
  draw(<List />)
  const list = host.querySelector('ul')!
  place([...list.querySelectorAll<HTMLElement>('li')], list)
  await act(async () => move(2))
  expect(shown()).toBe(true)
  expect(wash().dataset.glideTo).toBe('0 56 200 28')
  expect(wash().className).toContain('bg-raised')
})

test("shape: a marker such as a tab's underline sits where the shape says, over the open item, and slides with it", async () => {
  let open: (to: number) => void = () => {}
  const under = (tab: { x: number; y: number; w: number; h: number }) => ({ x: tab.x + 6, y: tab.y + tab.h + 5, w: tab.w - 12, h: 2 })
  function Tabs() {
    const [at, setAt] = useState(0)
    open = setAt
    return (
      <div role="tablist" className="relative">
        <HoverGlide follow='[aria-selected="true"]' shape={under} spring="base" className="bg-accent" />
        {['a', 'b'].map((name, i) => (
          <button key={name} role="tab" aria-selected={i === at} {...GLIDE_ROW}>
            {name}
          </button>
        ))}
      </div>
    )
  }
  draw(<Tabs />)
  const list = host.querySelector<HTMLElement>('[role="tablist"]')!
  const tabs = [...list.querySelectorAll<HTMLElement>('button')]
  tabs.forEach((tab, i) =>
    Object.defineProperties(tab, {
      offsetLeft: { configurable: true, get: () => i * 28 },
      offsetTop: { configurable: true, get: () => 9 },
      offsetWidth: { configurable: true, get: () => 26 },
      offsetHeight: { configurable: true, get: () => 26 },
      offsetParent: { configurable: true, get: () => list },
    }),
  )
  await act(async () => open(1))
  expect(wash().dataset.glideTo).toBe('34 40 14 2')
  // Over the tabs, not under them like a wash.
  expect(wash().className).not.toContain('-z-1')
  expect(host.querySelectorAll('.bg-accent')).toHaveLength(1)
})

test('follow: the wash is placed as the list renders, inside its act, with no update left for after it', async () => {
  const errors = vi.spyOn(console, 'error')
  draw(
    <ul className="relative isolate" role="listbox">
      <HoverGlide follow='[aria-selected="true"]' />
      <li role="option" aria-selected="true" {...GLIDE_ROW}>
        a
      </li>
    </ul>,
  )
  expect(shown()).toBe(true)
  await Promise.resolve()
  expect(errors.mock.calls.flat().join(' ')).not.toContain('not wrapped in act')
  errors.mockRestore()
})
