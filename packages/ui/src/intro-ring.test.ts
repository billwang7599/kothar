// @vitest-environment jsdom
// The startup ring: the same dots in the same places on every page that draws it, and no frames once it's formed.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { introScript } from '../intro-page.ts'
import { startPageUrl } from '../../desktop/src/start-page.ts'
import { drawRing, RING } from './intro-ring.ts'

const EPOCH = 1_800_000_000_000
let clock = 0
let frames: FrameRequestCallback[] = []
let animations: { keyframes: unknown; startTime: number; cancel: () => void }[] = []
let reduce = false
let resized: (() => void)[] = []

/** Canvases that note each dot drawn since the last clear, and its colour. */
let drawn: { dots: [number, number, number][]; colour: string }
beforeEach(() => {
  clock = 0
  frames = []
  animations = []
  reduce = false
  resized = []
  drawn = { dots: [], colour: '' }
  localStorage.clear()
  sessionStorage.clear()
  document.body.innerHTML = ''
  vi.stubGlobal('performance', { timeOrigin: EPOCH, now: () => clock })
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []))
  // Its own list, so a ring from another test hears nothing.
  vi.stubGlobal('addEventListener', (_: string, listener: () => void) => resized.push(listener))
  vi.stubGlobal('removeEventListener', (_: string, listener: () => void) => (resized = resized.filter((l) => l !== listener)))
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') ? reduce : false }))
  const context = {
    clearRect: () => (drawn.dots = []),
    arc: (x: number, y: number, r: number) => drawn.dots.push([x, y, r]),
    set fillStyle(colour: string) {
      drawn.colour = colour
    },
    setTransform() {},
    beginPath() {},
    moveTo() {},
    fill() {},
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockReturnValue(1200)
  vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockReturnValue(800)
  HTMLCanvasElement.prototype.animate = function (keyframes: unknown) {
    const animation = { keyframes, startTime: 0, cancel: vi.fn() }
    animations.push(animation)
    return animation as never
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (HTMLCanvasElement.prototype as Partial<HTMLCanvasElement>).animate
  delete (window as { kothar?: unknown }).kothar
  delete window.kotharRing
})

function frame(at: number) {
  clock = at
  const due = frames
  frames = []
  for (const run of due) run(clock)
}
const canvas = () => document.body.appendChild(document.createElement('canvas'))
const ring = (still = false) => drawRing(canvas(), RING, { start: EPOCH, colour: '#123456', still })!
const off = ([x, y]: [number, number, number]) => Math.hypot(x - 600, y - (400 - RING.lift))

test('the dots come in from the edges and make a ring, which then turns without a frame drawn', () => {
  ring()
  expect(drawn.dots.every(([x, y]) => x < 0 || x > 1200 || y < 0 || y > 800)).toBe(true)
  frame(RING.form / 2)
  expect(frames).toHaveLength(1)
  frame(RING.form)
  expect(drawn.dots).toHaveLength(RING.dots)
  for (const dot of drawn.dots) expect(Math.abs(off(dot) - RING.radius)).toBeLessThanOrEqual(RING.band)
  expect(frames).toHaveLength(0)
  // Turned by the browser, on the clock from the moment drawn.
  expect(animations).toMatchObject([{ keyframes: { transform: ['rotate(0)', 'rotate(360deg)'] }, startTime: RING.form }])
})

test('where a dot is follows from the clock alone: a ring begun later on another page has it in the same place', () => {
  const first = ring()
  clock = 5000
  const second = ring()
  for (const time of [200, 450, 5000, 61_234]) expect(second.at(EPOCH + time)).toEqual(first.at(EPOCH + time))
  // Turning, not still.
  expect(first.at(EPOCH + 5000)).not.toEqual(first.at(EPOCH + 5500))
})

/** Runs a page's own scripts, as the browser would. */
const run = (script: string) => new Function(script)()
const startPage = () => {
  const accents = { light: '#112233', dark: '#445566' }
  const page = decodeURIComponent(startPageUrl({ vibrancy: false, background: '#0e1016', accents }, true).split(',').slice(1).join(','))
  const parsed = new DOMParser().parseFromString(page, 'text/html')
  document.body.innerHTML = parsed.body.innerHTML
  run(parsed.querySelector('script')!.textContent!)
}

test.each([
  ['still gathering', 300],
  ['long formed', 9300],
])("the desktop's start page and the page after it draw the same dots, %s", (_, at) => {
  let began: number | undefined
  Object.assign(window, { kothar: { ringStarted: (start: number) => (began = start) } })
  startPage()
  frame(40)
  expect(began).toBe(EPOCH + 40)
  // Formed, the start page draws nothing more: what it drew last, its animation has turned since.
  frame(Math.min(at, 40 + RING.form))
  const turned = animations[0] ? ((at - animations[0].startTime) / RING.turn) * 2 * Math.PI : 0
  const before = drawn.dots.map(([x, y, r]): [number, number, number] => {
    const [dx, dy] = [x - 600, y - (400 - RING.lift)]
    return [600 + dx * Math.cos(turned) - dy * Math.sin(turned), 400 - RING.lift + dx * Math.sin(turned) + dy * Math.cos(turned), r]
  })
  // The next page has a clock of its own, started later.
  vi.stubGlobal('performance', { timeOrigin: EPOCH + at, now: () => 0 })
  document.body.innerHTML = '<div id="root"></div>'
  localStorage.setItem('kothar.scheme', 'dark')
  localStorage.setItem('kothar.ring', '#ffffff #0a0b0c #112233 #445566')
  Object.assign(window, { kothar: { ringStart: () => began } })
  run(introScript())
  expect(window.kotharRing).toBe(began)
  expect(document.querySelectorAll('#root > canvas')).toHaveLength(1)
  expect(drawn.colour).toBe('#445566')
  expect(document.documentElement.style.background).toBe('rgb(10, 11, 12)')
  const places = (dots: [number, number, number][]) => dots.map((d) => d.map((n) => n.toFixed(3)).join()).sort()
  expect(places(drawn.dots)).toEqual(places(before))
})

test("the page before the app's code: Default's accent when none is saved, and no ring once the intro has played", () => {
  document.body.innerHTML = '<div id="root"></div>'
  run(introScript())
  expect(drawn.colour).toBe('#2563d9')
  document.body.innerHTML = '<div id="root"></div>'
  sessionStorage.setItem('kothar.intro.played', 'true')
  run(introScript())
  expect(document.querySelector('canvas')).toBeNull()
})

test('Reduce Motion: the ring fades in where it is and stays still, on both pages', () => {
  reduce = true
  const still = ring(true)
  expect(still.at(EPOCH)).toEqual(still.at(EPOCH + 9999))
  expect(frames).toHaveLength(0)
  expect(animations).toMatchObject([{ keyframes: { opacity: [0, 1] } }])
  startPage()
  frame(40)
  expect(frames).toHaveLength(0)
  expect(animations.at(-1)).toMatchObject({ keyframes: { opacity: [0, 1] } })
})

test('a resize draws it again in the new middle; stopped, it is off the canvas and hears no more', () => {
  const r = ring()
  frame(RING.form)
  vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  resized.forEach((resize) => resize())
  expect(animations[0]!.cancel).toHaveBeenCalled()
  expect(drawn.dots.reduce((sum, [x]) => sum + x, 0) / RING.dots).toBeCloseTo(400, -2)
  r.stop()
  expect(drawn.dots).toHaveLength(0)
  expect(resized).toHaveLength(0)
  expect(frames).toHaveLength(0)
})
