// @vitest-environment jsdom
// Swiping between the chat and the sidebars (swipe.ts, DESIGN.md → Touch), over a page shaped like the window: the
// header's buttons open a sheet, its scrim closes it. jsdom lays nothing out, so widths are given and nothing slides.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { direction, EDGE_PX, endsOpen, landingOf, maySwipe, speedOf } from './swipe.ts'

let phone = true
let reduced = false
beforeEach(() => {
  phone = true
  reduced = false
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduced-motion') ? reduced : phone, media: q, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('innerWidth', 390)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ left: 0, top: 0, right: 390, bottom: 700, width: 390, height: 700 }) as DOMRect)
  document.body.innerHTML = `<div id="root">
    <header data-chat-header><button data-back aria-label="Spaces"></button><button aria-label="Right sidebar"></button></header>
    <main><p>A reply</p><pre style="overflow-x: auto"><code>wide</code></pre><textarea></textarea><input type="range" role="slider"></main></div>`
  document.querySelector('[data-back]')!.addEventListener('click', () => show('Left sidebar', '<nav></nav>'))
  document.querySelector('[aria-label="Right sidebar"]')!.addEventListener('click', () => show('Right sidebar', panel))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})


let panel = '<div role="tabpanel"></div>'
/** What the window does when a sidebar opens over the chat; pressing its scrim takes it away. */
function show(label: string, inside: string) {
  const root = document.getElementById('root')!
  root.insertAdjacentHTML('beforeend', `<div class="bg-backdrop" data-sheet-keep></div><div role="dialog" data-sheet data-state="open" aria-label="${label}">${inside}</div>`)
  root.querySelector('.bg-backdrop')!.addEventListener('click', () => root.querySelectorAll('.bg-backdrop, [data-sheet]').forEach((el) => el.remove()))
}
const sheet = () => document.querySelector<HTMLElement>('[data-sheet]')

let clock = 0
function touch(type: string, target: Element, x: number, y: number, fingers = 1) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const at = { identifier: 1, clientX: x, clientY: y }
  Object.defineProperties(event, { changedTouches: { value: [at] }, touches: { value: Array.from({ length: type === 'touchend' ? 0 : fingers }, () => at) }, timeStamp: { value: (clock += 40) } })
  target.dispatchEvent(event)
}
/** A finger down at the first point, through the rest, and up. */
function swipe(target: Element, ...points: [number, number][]) {
  touch('touchstart', target, ...points[0]!)
  for (const p of points.slice(1)) touch('touchmove', target, ...p)
  touch('touchend', target, ...points.at(-1)!)
}
const p = () => document.querySelector('p')!

test('direction is read once past a few px, and a tie or a mostly vertical move is up and down', () => {
  expect(direction(3, 2)).toBeUndefined()
  expect(direction(8, 2)).toBe('sideways')
  expect(direction(-8, 2)).toBe('sideways')
  expect(direction(7, 7)).toBe('updown')
  expect(direction(2, 9)).toBe('updown')
})

test('it lands at the speed it was let go, sooner the faster, on a curve every browser runs off the main thread', () => {
  // The curve's slope at its start, in px per ms.
  const start = (px: number, speed: number) => {
    const { ms, easing } = landingOf(px, speed)
    const [, x, y] = /^cubic-bezier\(([\d.]+), ([\d.]+), /.exec(easing)!
    return (Number(y) / Number(x)) * (px / ms)
  }
  expect(start(200, 1.5)).toBeCloseTo(1.5, 1)
  expect(start(120, 0.9)).toBeCloseTo(0.9, 1)
  expect(landingOf(200, 2).ms).toBeLessThan(landingOf(200, 1).ms)
  expect(landingOf(300, 0).ms).toBe(320)
  expect(landingOf(20, 5).ms).toBe(160)
})

test('it lands by distance, or by a flick either way whatever the distance', () => {
  expect(endsOpen(0.6, 0)).toBe(true)
  expect(endsOpen(0.4, 0)).toBe(false)
  expect(endsOpen(0.1, 0.6)).toBe(true)
  expect(endsOpen(0.9, -0.6)).toBe(false)
  // The speed is the end of the drag's: one that stopped before letting go has none.
  expect(speedOf([{ x: 0, t: 0 }, { x: 100, t: 100 }], 500)).toBe(0)
  expect(speedOf([{ x: 0, t: 0 }, { x: 40, t: 40 }, { x: 80, t: 80 }], 80)).toBe(1)
})

test('in a chat a swipe right opens the list, and a swipe left there goes back to the chat', () => {
  swipe(p(), [100, 300], [120, 302], [220, 303], [330, 304])
  expect(sheet()?.getAttribute('aria-label')).toBe('Left sidebar')
  // Swiping right on the list does nothing.
  swipe(sheet()!, [100, 300], [200, 300], [330, 300])
  expect(sheet()).not.toBeNull()
  swipe(sheet()!, [330, 300], [300, 300], [200, 300], [60, 300])
  expect(sheet()).toBeNull()
})

test('a swipe left opens the right sidebar, unless there is nothing in it', () => {
  swipe(p(), [300, 300], [280, 300], [160, 300], [60, 300])
  expect(sheet()?.getAttribute('aria-label')).toBe('Right sidebar')
  swipe(sheet()!, [60, 300], [90, 300], [200, 300], [340, 300])
  expect(sheet()).toBeNull()
  panel = '<p>No panels here.</p>'
  swipe(p(), [300, 300], [280, 300], [160, 300], [60, 300])
  panel = '<div role="tabpanel"></div>'
  expect(sheet()).toBeNull()
})

test('the sheet follows the finger 1:1, can be turned back, and a short drag undoes itself', () => {
  touch('touchstart', p(), 100, 300)
  touch('touchmove', p(), 110, 300)
  expect(sheet()!.style.translate).toBe('-390px')
  touch('touchmove', p(), 210, 300)
  expect(sheet()!.style.translate).toBe('-290px')
  touch('touchmove', p(), 160, 300)
  expect(sheet()!.style.translate).toBe('-340px')
  touch('touchmove', p(), 130, 300)
  touch('touchend', p(), 130, 300)
  expect(sheet()).toBeNull()
})

test('it leaves alone vertical moves, second fingers, wide code, fields, sliders and the screen’s edges', () => {
  swipe(p(), [100, 300], [104, 320], [300, 330])
  expect(sheet()).toBeNull()
  touch('touchstart', p(), 100, 300)
  touch('touchmove', p(), 200, 300, 2)
  touch('touchend', p(), 200, 300)
  expect(sheet()).toBeNull()
  const pre = document.querySelector('pre')!
  expect(maySwipe(pre.firstElementChild, 200)).toBe(true)
  Object.defineProperties(pre, { scrollWidth: { value: 900 }, clientWidth: { value: 300 } })
  expect(maySwipe(pre.firstElementChild, 200)).toBe(false)
  expect(maySwipe(document.querySelector('textarea'), 200)).toBe(false)
  expect(maySwipe(document.querySelector('[role=slider]'), 200)).toBe(false)
  expect(maySwipe(p(), EDGE_PX - 1)).toBe(false)
  expect(maySwipe(p(), 390 - EDGE_PX + 1)).toBe(false)
  expect(maySwipe(p(), 200)).toBe(true)
})

test('a popup over the app takes every touch', () => {
  document.body.insertAdjacentHTML('beforeend', '<div role="dialog" data-state="open"></div>')
  expect(maySwipe(p(), 200)).toBe(false)
})

test('a sidebar that would dock is left to its button', () => {
  phone = false
  vi.stubGlobal('innerWidth', 1366)
  swipe(p(), [100, 300], [220, 300], [900, 300])
  expect(sheet()).toBeNull()
})

test('the keyboard goes as a swipe starts', () => {
  const box = document.querySelector('textarea')!
  box.focus()
  touch('touchstart', p(), 100, 300)
  expect(document.activeElement).toBe(box)
  touch('touchmove', p(), 130, 300)
  expect(document.activeElement).not.toBe(box)
  touch('touchend', p(), 130, 300)
})

test('with Reduce Motion nothing follows the finger: it switches on letting go', () => {
  reduced = true
  touch('touchstart', p(), 100, 300)
  touch('touchmove', p(), 250, 300)
  expect(sheet()).toBeNull()
  touch('touchmove', p(), 330, 300)
  touch('touchend', p(), 330, 300)
  expect(sheet()?.getAttribute('aria-label')).toBe('Left sidebar')
})

test('caught while it lands it follows the finger again; all but landed, a tap is a tap', () => {
  const landing = { onfinish: null as null | (() => void), cancel: vi.fn() }
  HTMLElement.prototype.animate = vi.fn(() => landing) as never
  try {
    swipe(p(), [100, 300], [120, 300], [220, 300], [360, 300])
    // Still 100 px to go.
    vi.stubGlobal('getComputedStyle', () => ({ translate: '-100px', overflowX: 'visible' }))
    touch('touchstart', p(), 200, 300)
    expect(landing.cancel).toHaveBeenCalled()
    touch('touchmove', p(), 180, 300)
    expect(sheet()!.style.translate).toBe('-120px')
    touch('touchmove', p(), 380, 300)
    touch('touchend', p(), 380, 300)
    sheet()!.style.width = 'auto'
    vi.stubGlobal('getComputedStyle', () => ({ translate: '-3px', overflowX: 'visible' }))
    const row = sheet()!.appendChild(document.createElement('button'))
    touch('touchstart', row, 200, 300)
    const up = new Event('touchend', { bubbles: true, cancelable: true })
    Object.defineProperties(up, { changedTouches: { value: [{ identifier: 1, clientX: 200, clientY: 300 }] }, touches: { value: [] } })
    row.dispatchEvent(up)
    expect(up.defaultPrevented).toBe(false)
    expect(sheet()!.style.translate).toBe('')
  } finally {
    delete (HTMLElement.prototype as { animate?: unknown }).animate
  }
})

/** A finger down and up again on the same spot, `held` ms later; whether the browser was told not to click. */
function tap(target: Element, held = 40) {
  touch('touchstart', target, 200, 300)
  clock += held - 40
  const up = new Event('touchend', { bubbles: true, cancelable: true })
  Object.defineProperties(up, { changedTouches: { value: [{ identifier: 1, clientX: 201, clientY: 300 }] }, touches: { value: [] }, timeStamp: { value: (clock += 40) } })
  target.dispatchEvent(up)
  return up.defaultPrevented
}
/** A space's row in the open list, and how often it was pressed. */
function row() {
  const pressed = vi.fn()
  const button = sheet()!.appendChild(document.createElement('button'))
  button.innerHTML = '<span>Invoices</span>'
  button.addEventListener('click', pressed)
  return { name: button.firstElementChild!, pressed }
}
const openList = () => swipe(p(), [100, 300], [120, 300], [220, 300], [360, 300])

test('the first tap after a swipe presses what it hit, as the browser may send no click for it', () => {
  clock += 5000
  openList()
  const { name, pressed } = row()
  // Once: the browser is told not to click too.
  expect(tap(name)).toBe(true)
  expect(pressed).toHaveBeenCalledTimes(1)
  // The next one is the browser's.
  expect(tap(name)).toBe(false)
  expect(pressed).toHaveBeenCalledTimes(1)
})

test.each([
  ['held', () => row().name, 500],
  ['on no control', () => sheet()!, 40],
])('%s, the first touch after a swipe is the browser’s', (_, target, held) => {
  clock += 5000
  openList()
  expect(tap(target(), held)).toBe(false)
})

test('after the list was scrolled, a tap is the browser’s: it may be one to stop the scroll', () => {
  clock += 5000
  openList()
  const { name, pressed } = row()
  swipe(name, [200, 300], [200, 280], [200, 200])
  expect(tap(name)).toBe(false)
  expect(pressed).not.toHaveBeenCalled()
})

test('a tap while the list still slides in presses the row there once it is open; on no row, it slides on', () => {
  clock += 5000
  const animate = vi.fn(() => ({ onfinish: null, cancel: vi.fn() }))
  HTMLElement.prototype.animate = animate as never
  // Most of it still to come: by distance alone, it would go back.
  vi.stubGlobal('getComputedStyle', () => ({ translate: '-300px', overflowX: 'visible' }))
  try {
    openList()
    const { name, pressed } = row()
    document.elementFromPoint = () => sheet()
    expect(tap(p())).toBe(true)
    expect(animate).toHaveBeenLastCalledWith([{ translate: '-300px' }, { translate: '0px' }], expect.anything())
    expect(pressed).not.toHaveBeenCalled()
    document.elementFromPoint = () => name
    expect(tap(p())).toBe(true)
    expect(pressed).toHaveBeenCalledTimes(1)
    expect(sheet()!.style.translate).toBe('')
  } finally {
    delete (HTMLElement.prototype as { animate?: unknown }).animate
    delete (document as { elementFromPoint?: unknown }).elementFromPoint
  }
})
