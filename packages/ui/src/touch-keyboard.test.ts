// @vitest-environment jsdom
// When a phone's keyboard stays up and when it goes (touch-keyboard.ts; DESIGN.md → Touch).
import { beforeEach, expect, test, vi } from 'vitest'

// Loading it starts it, on this page, whose visible part the test makes shorter as a keyboard does.
const view = vi.hoisted(() => Object.assign(new EventTarget(), { height: 844 }))
vi.stubGlobal('visualViewport', view)
vi.stubGlobal('innerHeight', 844)
const { PULL_PX } = await import('./touch-keyboard.ts')

const at = (part: string) => document.querySelector<HTMLElement>(part)!
beforeEach(() => {
  document.body.innerHTML = `
    <div data-transcript-scroller><p id="reply">A reply</p><button id="approve">Approve</button></div>
    <div data-composer><textarea></textarea><div data-composer-toolbar><button id="send">Send</button></div></div>
    <button id="elsewhere">Elsewhere</button><input id="search">`
})

/** Presses it as a browser does, reporting whether focus was left to move. */
const movesFocus = (part: string) => at(part).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
const finger = (type: string, part: string, ...points: [number, number][]) =>
  at(part).dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches: points.map(([clientX, clientY]) => ({ clientX, clientY })) }))

test('Send, the box’s other buttons and the chat’s own leave the cursor, and so the keyboard, in the box', () => {
  at('textarea').focus()
  expect(movesFocus('#send')).toBe(false)
  // Approve too: the box shrinking as it lost focus moved the button from under the finger, and the tap was lost.
  expect(movesFocus('#approve')).toBe(false)
  // The words of a reply aren't a button: a tap there puts the keyboard away, as anywhere else.
  expect(movesFocus('#reply')).toBe(true)
  // Any other button takes focus as it always did, and so does Send with the keyboard down.
  expect(movesFocus('#elsewhere')).toBe(true)
  at('textarea').blur()
  expect(movesFocus('#send')).toBe(true)
})

test('pulling the transcript down to read back puts the keyboard away', () => {
  at('textarea').focus()
  finger('touchstart', '#reply', [100, 200])
  finger('touchmove', '#reply', [100, 200 + PULL_PX - 1])
  expect(document.activeElement).toBe(at('textarea'))
  finger('touchmove', '#reply', [100, 200 + PULL_PX])
  expect(document.activeElement).toBe(document.body)
})

test('a push up, a sideways swipe, a pinch, or a pull on the box itself leaves the keyboard up', () => {
  at('textarea').focus()
  finger('touchstart', '#reply', [100, 200])
  finger('touchmove', '#reply', [100, 100])
  finger('touchstart', '#reply', [100, 200])
  finger('touchmove', '#reply', [200, 230])
  finger('touchstart', '#reply', [100, 200], [150, 250])
  finger('touchmove', '#reply', [100, 300], [150, 350])
  finger('touchstart', 'textarea', [100, 400])
  finger('touchmove', 'textarea', [100, 500])
  expect(document.activeElement).toBe(at('textarea'))
})

test('a field other than the message box keeps its keyboard', () => {
  at('#search').focus()
  finger('touchstart', '#reply', [100, 200])
  finger('touchmove', '#reply', [100, 300])
  expect(document.activeElement).toBe(at('#search'))
})

test('the page says when the keyboard is up, whatever has the cursor: a phone on its side hides the header by it', () => {
  const says = (height: number) => {
    view.height = height
    view.dispatchEvent(new Event('resize'))
    return document.documentElement.hasAttribute('data-keyboard')
  }
  at('textarea').focus()
  expect(says(500)).toBe(true)
  // Android's back puts the keyboard away and leaves the cursor in the box: the header, with its way back, returns.
  expect(says(844)).toBe(false)
  // Safari's bar sliding away isn't a keyboard.
  expect(says(790)).toBe(false)
})
