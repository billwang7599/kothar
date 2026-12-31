// @vitest-environment jsdom
// Settings' folds glide for the user's click and open at once for search, a link and the browser's find (rows.tsx useGlide).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { revealSetting } from './search.ts'
import { Advanced } from './rows.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type Glide = { frames: Keyframe[]; direction?: string; reversed: number; onfinish: (() => void) | null; cancel: () => void; reverse: () => void }
let glides: Glide[]
let height: number
let root: Root
let host: HTMLElement
beforeEach(() => {
  localStorage.clear()
  glides = []
  height = 200
  Element.prototype.animate = function (frames: Keyframe[], options: KeyframeAnimationOptions) {
    const glide: Glide = { frames, direction: options.direction, reversed: 0, onfinish: null, cancel: () => {}, reverse: () => void glide.reversed++ }
    glides.push(glide)
    return glide
  } as never
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => height })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete (Element.prototype as Partial<Element>).animate
  delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight
})

const render = (reducedMotion: 'always' | 'never' = 'never') =>
  act(() => root.render(<MotionConfig reducedMotion={reducedMotion}><Advanced page="general"><p id="setting-far">Far</p></Advanced></MotionConfig>))
const fold = () => host.querySelector('details')!
const turned = () => fold().querySelector('summary')!.hasAttribute('data-open')
// The toggle event comes a task after details opens or shuts.
const toggled = (run: () => void) =>
  act(async () => {
    const seen = new Promise((done) => fold().addEventListener('toggle', done, { once: true }))
    run()
    await seen
  })
const click = () => fold().querySelector('summary')!.click()

test('a click glides More open to its height, and shut again before it hides what’s in it', async () => {
  render()
  await toggled(click)
  expect(glides.map((g) => [g.frames.map((f) => f.height), g.direction])).toEqual([[['0px', '200px'], 'normal']])
  act(() => glides[0]!.onfinish!())
  expect([fold().open, turned(), localStorage.getItem('kothar.settings.advanced.general')]).toEqual([true, true, 'true'])
  act(click)
  expect(glides[1]!.direction).toBe('reverse')
  // Still drawn while it shuts, its › already turned back.
  expect([fold().open, turned()]).toEqual([true, false])
  await toggled(() => glides[1]!.onfinish!())
  expect([fold().open, localStorage.getItem('kothar.settings.advanced.general')]).toEqual([false, 'false'])
})

test('clicked again on its way, it turns round from where it is', async () => {
  render()
  await toggled(click)
  act(click)
  expect([glides.length, glides[0]!.reversed, turned()]).toEqual([1, 1, false])
  await toggled(() => glides[0]!.onfinish!())
  expect(fold().open).toBe(false)
})

test('a very tall one, or any with Reduce Motion, opens at once', async () => {
  height = 700
  render()
  await toggled(click)
  await toggled(click)
  height = 200
  render('always')
  await toggled(click)
  expect([glides.length, fold().open]).toEqual([0, true])
})

test('search and the browser’s find open it at once, and only search leaves what it remembers alone', async () => {
  render()
  await toggled(() => revealSetting('setting-far'))
  expect([fold().open, turned(), glides.length, localStorage.getItem('kothar.settings.advanced.general')]).toEqual([true, true, 0, null])
})
