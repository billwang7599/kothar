// @vitest-environment jsdom
// When a phone's keyboard stays up and when it goes (touch-keyboard.ts; DESIGN.md → Touch).
import { beforeEach, expect, test, vi } from 'vitest'

// Loading it starts it, on this page, whose visible part the test makes shorter as a keyboard does.
const view = vi.hoisted(() => Object.assign(new EventTarget(), { height: 844 }))
vi.stubGlobal('visualViewport', view)
vi.stubGlobal('innerHeight', 844)
const { COAST_MS, PRESS_MS, PULL_PX, TAP_PX } = await import('./touch-keyboard.ts')

const at = (part: string) => document.querySelector<HTMLElement>(part)!
beforeEach(() => {
  now += 60_000
  document.body.innerHTML = `
    <div data-transcript-scroller id="chat"><p id="reply">A reply</p><button id="approve">Approve</button><details><summary id="steps">Steps</summary></details>
      <a id="link" href="#x"><b id="inlink">a link</b></a><span id="file" style="cursor: pointer">src/a.ts</span></div>
    <div data-composer><div id="tray"><p id="skill">/skill</p></div><textarea></textarea><div data-composer-toolbar><button id="send">Send</button></div></div>
    <button id="elsewhere">Elsewhere</button><input id="search">`
})

/** Presses it as a browser does, reporting whether focus was left to move. */
const movesFocus = (part: string) => at(part).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
let now = 0
/** An event at `now`, which only the tests move on. */
const timed = (type: string, more: object = {}) => {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), more)
  Object.defineProperty(event, 'timeStamp', { value: now })
  return event
}
const finger = (type: string, part: string, ...points: [number, number][]) =>
  at(part).dispatchEvent(timed(type, { touches: points.map(([clientX, clientY]) => ({ clientX, clientY })) }))
/** A finger down on `part`, held `ms`, and up again, having strayed `px`. Reports whether a click may follow. */
const tap = (part: string, { ms = 60, px = 0 } = {}) => {
  finger('touchstart', part, [100, 200])
  now += ms
  if (px) finger('touchmove', part, [100 + px, 200])
  return finger('touchend', part)
}
/** A finger pulled down `part` by `px`, resting `held` ms first. */
const pull = (part: string, { px = PULL_PX, held = 0 } = {}) => {
  finger('touchstart', part, [100, 200])
  now += held
  finger('touchmove', part, [100, 200 + px / 2 + 5])
  finger('touchmove', part, [100, 200 + px])
  finger('touchend', part)
}
const keyboardStays = () => document.activeElement === at('textarea')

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

test('a push up, a sideways swipe or a pinch leaves the keyboard up', () => {
  at('textarea').focus()
  finger('touchstart', '#reply', [100, 200])
  finger('touchmove', '#reply', [100, 100])
  finger('touchstart', '#reply', [100, 200])
  finger('touchmove', '#reply', [200, 230])
  finger('touchstart', '#reply', [100, 200], [150, 250])
  finger('touchmove', '#reply', [100, 300], [150, 350])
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

test('a tap on the chat’s words, or the space around them, puts the keyboard away', () => {
  for (const part of ['#reply', '#chat']) {
    at('textarea').focus()
    // No click follows: the page slides back as the keyboard goes, and an iPhone's click landed further down it.
    expect(tap(part), part).toBe(false)
    expect(document.activeElement, part).toBe(document.body)
  }
})

test('a tap on what answers one, a wobble past a tap, a long press and a second finger leave it up', () => {
  at('textarea').focus()
  for (const part of ['#approve', '#steps', '#inlink', '#file', '#send', 'textarea', '#elsewhere']) {
    expect(tap(part), part).toBe(true)
    expect(keyboardStays(), part).toBe(true)
  }
  tap('#reply', { px: TAP_PX + 1 })
  tap('#reply', { ms: PRESS_MS })
  finger('touchstart', '#reply', [100, 200])
  finger('touchstart', '#reply', [100, 200], [150, 250])
  finger('touchend', '#reply', [150, 250])
  finger('touchend', '#reply')
  finger('touchstart', '#reply', [100, 200])
  finger('touchcancel', '#reply')
  expect(keyboardStays()).toBe(true)
})

test('a tap that stops the chat coasting from a flick leaves it up; one while a reply streams doesn’t', () => {
  const scrolls = () => at('#chat').dispatchEvent(timed('scroll'))
  at('textarea').focus()
  finger('touchstart', '#reply', [100, 300])
  finger('touchmove', '#reply', [100, 100])
  finger('touchend', '#reply')
  now += 500
  scrolls()
  now += 16
  tap('#reply')
  expect(keyboardStays()).toBe(true)
  // A streaming reply keeps the chat moving too, but no finger set it going lately.
  now += COAST_MS
  scrolls()
  now += 16
  tap('#reply')
  expect(keyboardStays()).toBe(false)
})

test('words selected in the chat: the tap that lets them go, and dragging their ends, leave the keyboard up', () => {
  at('textarea').focus()
  getSelection()!.selectAllChildren(at('#reply'))
  tap('#reply')
  pull('#reply')
  expect(keyboardStays()).toBe(true)
  getSelection()!.removeAllRanges()
  at('textarea').focus()
  pull('#reply')
  expect(keyboardStays()).toBe(false)
})

test('swiping down from the box puts the keyboard away, from its text or its row', () => {
  for (const part of ['textarea', '#send']) {
    at('textarea').focus()
    pull(part)
    expect(document.activeElement, part).toBe(document.body)
  }
})

test('swiping down the box leaves it up while something there scrolls that way, or the cursor or a selection is dragged', () => {
  const box = at('textarea') as HTMLTextAreaElement
  box.value = 'A long draft'
  box.focus()
  box.scrollTop = 30
  pull('textarea')
  box.scrollTop = 0
  at('#tray').scrollTop = 10
  pull('#skill')
  // Held first: the cursor is picked up.
  pull('textarea', { held: PRESS_MS + 1 })
  // The cursor moved with the finger.
  box.setSelectionRange(2, 2)
  finger('touchstart', 'textarea', [100, 200])
  box.setSelectionRange(5, 5)
  finger('touchmove', 'textarea', [100, 200 + PULL_PX])
  // The end of a selection.
  box.setSelectionRange(2, 6)
  pull('textarea')
  expect(keyboardStays()).toBe(true)
  box.setSelectionRange(2, 2)
  pull('textarea')
  expect(keyboardStays()).toBe(false)
})

test('a draft folds to its first line with words in it, and a tap opens it with the cursor where it was left', () => {
  const box = at('textarea') as HTMLTextAreaElement
  box.style.lineHeight = '24px'
  box.value = '\n  \nHello\nthere'
  box.focus()
  box.setSelectionRange(8, 8)
  box.scrollTop = 72
  // touch.css folds it on a phone as it loses the cursor.
  box.style.whiteSpace = 'pre'
  box.blur()
  expect(box.scrollTop).toBe(48)
  // The browser is kept from putting the cursor under the finger.
  expect(movesFocus('textarea')).toBe(false)
  expect(keyboardStays()).toBe(true)
  expect(box.selectionStart).toBe(8)
  // Not folded (a tablet), the tap places the cursor as anywhere.
  box.blur()
  box.style.whiteSpace = ''
  expect(movesFocus('textarea')).toBe(true)
})
