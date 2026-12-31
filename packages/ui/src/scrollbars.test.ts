// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LINGER_MS, REST, showScrollbarsOnScroll } from './scrollbars.ts'

let stop: () => void
let chat: HTMLElement
let row: HTMLElement
let list: HTMLElement
let composer: HTMLTextAreaElement

/** A 400 × 300 box with more in it than fits, its bar down the right edge. */
function scroller() {
  const box = document.createElement('div')
  Object.defineProperties(box, { scrollHeight: { value: 2000 }, clientHeight: { value: 300 }, scrollWidth: { value: 400 }, clientWidth: { value: 400 } })
  box.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300)
  document.body.append(box)
  return box
}
const mouse = (type: string, target: Element, x: number, more: PointerEventInit = {}) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: 100, pointerType: 'mouse', ...more }))
const wheel = (target: Element, x = 200) => target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 50, clientX: x, clientY: 100 }))
const key = (target: Element, name: string) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: name }))
const scroll = (box: Element) => box.dispatchEvent(new Event('scroll'))
const showing = () => [...document.querySelectorAll('[data-scrolling]')]
const BAR = 395

beforeEach(() => {
  vi.useFakeTimers()
  chat = scroller()
  row = chat.appendChild(document.createElement('p'))
  list = scroller()
  composer = document.body.appendChild(document.createElement('textarea'))
  stop = showScrollbarsOnScroll()
})
afterEach(() => {
  stop()
  document.body.replaceChildren()
  vi.useRealTimers()
})

test('nothing shows at rest; a wheel shows the bar of the box that scrolls, and only that one', () => {
  expect(showing()).toEqual([])
  wheel(row)
  expect(showing()).toEqual([])
  scroll(chat)
  expect(showing()).toEqual([chat])
  wheel(list)
  scroll(list)
  expect(showing()).toEqual([list])
})

test('it stays while the box keeps scrolling and goes a second after the last scroll', () => {
  for (let i = 0; i < 5; i++) {
    wheel(row)
    scroll(chat)
    vi.advanceTimersByTime(700)
  }
  expect(showing()).toEqual([chat])
  vi.advanceTimersByTime(LINGER_MS - 700 - 1)
  expect(showing()).toEqual([chat])
  vi.advanceTimersByTime(1)
  expect(showing()).toEqual([])
})

test("what Kothar scrolls itself shows no bar, and doesn't keep the user's showing", () => {
  scroll(chat)
  // Typing a message, its spaces and arrows too, while the chat above follows its reply.
  for (const name of ['a', ' ', 'ArrowUp', 'End']) key(composer, name)
  scroll(chat)
  // A click in the chat whose answer scrolls it.
  mouse('pointerdown', row, 200)
  scroll(chat)
  mouse('pointerup', row, 200)
  scroll(chat)
  expect(showing()).toEqual([])
  wheel(row)
  scroll(chat)
  for (let i = 0; i < 20; i++) {
    vi.advanceTimersByTime(100)
    scroll(chat)
  }
  expect(showing()).toEqual([])
})

test('scrolling keys show it: pressed in the box, or with nothing focused; Space not on a button', () => {
  const button = row.appendChild(document.createElement('button'))
  key(button, ' ')
  scroll(chat)
  expect(showing()).toEqual([])
  key(button, 'PageDown')
  scroll(chat)
  expect(showing()).toEqual([chat])
  vi.advanceTimersByTime(LINGER_MS)
  key(document.body, ' ')
  scroll(chat)
  expect(showing()).toEqual([chat])
})

test('a held thumb keeps its bar however long, and it goes a second after the release', () => {
  wheel(row)
  scroll(chat)
  mouse('pointermove', chat, BAR)
  mouse('pointerdown', chat, BAR)
  vi.advanceTimersByTime(5000)
  // Dragged off to the side, as people do; browsers report no moves meanwhile.
  scroll(chat)
  vi.advanceTimersByTime(5000)
  expect(showing()).toEqual([chat])
  mouse('pointerup', document.body, 700)
  vi.advanceTimersByTime(LINGER_MS - 1)
  expect(showing()).toEqual([chat])
  vi.advanceTimersByTime(1)
  expect(showing()).toEqual([])
})

test('the pointer resting on the bar keeps it, until it moves off, onto the page or out of the window', () => {
  for (const leave of [() => mouse('pointermove', row, 200), () => mouse('pointerout', chat, BAR, { relatedTarget: null })]) {
    wheel(chat, BAR)
    scroll(chat)
    vi.advanceTimersByTime(5000)
    expect(showing()).toEqual([chat])
    leave()
    vi.advanceTimersByTime(LINGER_MS)
    expect(showing()).toEqual([])
  }
})

test('a release that was never reported (let go of outside the window) still lets it go', () => {
  mouse('pointerdown', chat, BAR)
  scroll(chat)
  mouse('pointermove', row, 200, { buttons: 0 })
  vi.advanceTimersByTime(LINGER_MS)
  expect(showing()).toEqual([])
})

test('a finger shows it, and through the coast after a flick', () => {
  row.dispatchEvent(new Event('touchmove', { bubbles: true }))
  scroll(chat)
  vi.advanceTimersByTime(900)
  scroll(chat)
  vi.advanceTimersByTime(900)
  expect(showing()).toEqual([chat])
})

test("the page's own scroll marks its root, as in an extension's page", () => {
  wheel(row)
  document.dispatchEvent(new Event('scroll'))
  expect(showing()).toEqual([document.documentElement])
})

test('every bar but the marked one is clear, only by colour, and not on touch or with more contrast', () => {
  expect([...document.querySelectorAll('style')].map((style) => style.textContent)).toContain(REST)
  expect(REST).toContain('@media not ((pointer: coarse) or (prefers-contrast: more) or (forced-colors: active)) {')
  expect(REST).toContain(':where(:not([data-scrolling])) { scrollbar-color: transparent transparent }')
  expect(REST).toContain('.scroll-inset:not([data-scrolling])::-webkit-scrollbar-thumb { background-color: transparent !important }')
  // Never a size: the room is there whether or not the bar is.
  expect(REST).not.toMatch(/width|gutter|overflow|display/)
  // Stopped, or never started, bars show as usual.
  stop()
  expect(document.querySelector('style')).toBeNull()
})
