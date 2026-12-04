// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'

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
