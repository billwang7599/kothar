// @vitest-environment jsdom
// The Inbox sphere's maths and drawing: what each space's dot shows, where it is, and when a frame is asked for.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { sphereLine } from './inbox-cards.ts'
import { createSphere, placeSpaces, SPHERE_SIDE, type Sphere, type SphereSpace, type SphereState } from './sphere-field.ts'

let frames: Map<number, FrameRequestCallback>
let clock: number
let reduce: boolean
let hidden: boolean
let focused: boolean
let ratio: { dpr: number; listeners: (() => void)[] }
let motionChanged: (() => void)[]
let resize: (width: number, height: number) => void
let scrolled: (onScreen: boolean) => void
let watching: number
/** What the last picture had: each disc's radius, colour and strength (the ball's far dots are the ones not `round`), and how many glows. */
let drawn: { discs: { x: number; y: number; r: number; colour: string; alpha: number; round: boolean }[]; glows: number; pictures: number }
let unmount: (() => void) | undefined

const css = { color: 'rgb(1, 2, 3)', outlineColor: 'rgb(200, 100, 0)' }
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  frames = new Map()
  clock = 0
  reduce = hidden = false
  focused = true
  ratio = { dpr: 1, listeners: [] }
  motionChanged = []
  watching = 0
  drawn = { discs: [], glows: 0, pictures: 0 }
  let ids = 0
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => (frames.set(++ids, frame), ids))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduce') && reduce,
    addEventListener: (_: string, listener: () => void) => (query.includes('reduce') ? motionChanged : ratio.listeners).push(listener),
  }))
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('ResizeObserver', class {
    constructor(changed: (entries: unknown[]) => void) {
      resize = (width, height) => changed([{ contentRect: { width, height } }])
    }
    observe = () => watching++
    disconnect = () => watching--
  })
  vi.stubGlobal('IntersectionObserver', class {
    constructor(changed: (entries: unknown[]) => void) {
      scrolled = (isIntersecting) => changed([{ isIntersecting }])
    }
    observe = () => watching++
    disconnect = () => watching--
  })
  vi.stubGlobal('getComputedStyle', () => css)
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'))
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeContext() as never)
})
afterEach(() => {
  unmount?.()
  unmount = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function fakeContext() {
  const nothing = () => {}
  return {
    fillStyle: '', strokeStyle: '', globalAlpha: 1, globalCompositeOperation: 'source-over', lineWidth: 1,
    clearRect: () => (drawn = { discs: [], glows: 0, pictures: drawn.pictures + 1 }),
    arc(x: number, y: number, r: number) {
      if (this.globalCompositeOperation === 'source-over') drawn.discs.push({ x, y, r, colour: this.fillStyle, alpha: this.globalAlpha, round: true })
    },
    rect(x: number, y: number, side: number) {
      drawn.discs.push({ x: x + side / 2, y: y + side / 2, r: side / 2, colour: this.fillStyle, alpha: this.globalAlpha, round: false })
    },
    drawImage: () => drawn.glows++,
    createRadialGradient: () => ({ addColorStop: nothing }),
    beginPath: nothing, moveTo: nothing, lineTo: nothing, fill: nothing, stroke: nothing, fillRect: nothing, setTransform: nothing,
  }
}

const spaces = (...states: SphereState[]): SphereSpace[] => states.map((state, i) => ({ id: `space-${i}`, name: `Space ${i}`, state }))

function open(shown: SphereSpace[], height = SPHERE_SIDE, places = new Map<string, number>()) {
  const sphere = createSphere(undefined, places)!
  const box = document.createElement('div')
  sphere.show(shown, undefined)
  unmount = sphere.mount(box)
  resize(400, height)
  return { sphere, box }
}
/** Runs the frames asked for, 16 ms apart, until there are none or `most` have run. How many ran. */
function run(most = 600) {
  for (let ran = 0; ran < most; ran++) {
    if (!frames.size) vi.advanceTimersByTime(50)
    const [next] = frames
    if (!next) return ran
    frames.delete(next[0])
    next[1]((clock += 16))
  }
  return most
}
const waiting = () => frames.size + vi.getTimerCount()

/** Where a space's dot is, found as a pointer would find it: the middle of the points that name it. */
function where(sphere: Sphere, id: string, step = 3) {
  let [x, y, n] = [0, 0, 0]
  for (let atX = 0; atX < 400; atX += step)
    for (let atY = 0; atY < SPHERE_SIDE; atY += step) if (sphere.at(atX, atY) === id) [x, y, n] = [x + atX, y + atY, n + 1]
  return n ? { x: x / n, y: y / n } : undefined
}

test('the line says what the spaces do, with the right plurals', () => {
  expect(sphereLine(spaces('running', 'running', 'needs', 'reply', 'reply', 'reply', 'idle'))).toBe('2 running, 1 needs you, 3 replies')
  expect(sphereLine(spaces('needs', 'needs', 'reply'))).toBe('2 need you, 1 reply')
  expect(sphereLine(spaces('running'))).toBe('1 running')
  expect(sphereLine([])).toBe('No spaces yet')
  expect(sphereLine(spaces('idle'))).toBe('All quiet in your space')
  expect(sphereLine(spaces('idle', 'idle'))).toBe('All quiet in your 2 spaces')
})

test("a space's place comes from its id, and stays as others come and go", () => {
  const ids = Array.from({ length: 50 }, (_, i) => `space-${i}`)
  const places = new Map<string, number>()
  placeSpaces(ids, places)
  expect(new Set(places.values()).size).toBe(50)
  const again = new Map<string, number>()
  placeSpaces(ids, again)
  expect([...again]).toEqual([...places])

  const before = new Map(places)
  const fewer = ids.filter((_, i) => i % 3)
  placeSpaces([...fewer, 'new-one'], places)
  expect(places.size).toBe(fewer.length + 1)
  for (const id of fewer) expect(places.get(id)).toBe(before.get(id))
  // The order they're listed in moves nothing either.
  placeSpaces(['new-one', ...fewer.toReversed()], places)
  for (const id of fewer) expect(places.get(id)).toBe(before.get(id))
})

test.each([0, 1, 5, 50])('with %i spaces, each has a dot that looks like its state', (count) => {
  const kinds: SphereState[] = ['needs', 'running', 'reply', 'idle']
  open(spaces(...Array.from({ length: count }, (_, i) => kinds[i % 4]!)))
  const of = (state: SphereState) => Array.from({ length: count }, (_, i) => kinds[i % 4]).filter((s) => s === state).length
  expect(drawn.glows).toBe(of('running'))
  // One needing the user: its dot, its ring, and the foot of its line when the line shows. Only those are amber.
  const amber = drawn.discs.filter((d) => d.colour === css.outlineColor).length
  expect(amber).toBeGreaterThanOrEqual(of('needs') * 2)
  expect(amber).toBeLessThanOrEqual(of('needs') * 3)
  // The ball itself is there however many spaces there are.
  expect(drawn.discs.length).toBeGreaterThan(700)
})

test('what a space does shows from the far side too: a running dot there is stronger than an idle one, a reply stronger still', () => {
  reduce = true
  // Two places across the ball from each other. The one that needs the user is turned to the front, so the other is behind.
  const [front, back] = [400, 438]
  const behind = (state: SphereState) => {
    open(spaces('needs', state), SPHERE_SIDE, new Map([['space-0', front], ['space-1', back]]))
    // The spaces behind are drawn after the ball's far dots, before its near ones: the first round one is this one.
    const dot = drawn.discs.find((d) => d.round)!
    unmount!()
    return dot
  }
  const [idle, running, reply] = [behind('idle'), behind('running'), behind('reply')]
  expect(Math.hypot(running.x - idle.x, running.y - idle.y)).toBeLessThan(2)
  expect(running.alpha).toBeGreaterThan(idle.alpha * 1.5)
  expect(running.r).toBeGreaterThan(idle.r * 1.2)
  expect(reply.alpha).toBeGreaterThan(running.alpha)
  expect(reply.r).toBeGreaterThan(running.r)
  // Still a little weaker than in front, where a dot is drawn in full.
  expect(reply.alpha).toBeLessThan(1)
})

test('one that needs the user is never under another', () => {
  reduce = true
  const beside = new Map([['space-0', 400], ['space-1', 400]])
  open(spaces('needs', 'running'), SPHERE_SIDE, beside)
  expect(drawn.discs.at(-1)!.colour).toBe(css.outlineColor)
})

test('a dot takes on its new state over some frames, and then none are asked for', () => {
  const { sphere } = open(spaces('idle', 'idle'))
  run()
  expect(waiting()).toBe(0)
  sphere.show(spaces('needs', 'idle'), undefined)
  expect(run(5)).toBe(5)
  expect(run()).toBeLessThan(300)
  expect(waiting()).toBe(0)
  expect(drawn.discs.some((d) => d.colour === css.outlineColor)).toBe(true)
  // What's already shown draws nothing.
  sphere.show(spaces('needs', 'idle'), undefined)
  expect(waiting()).toBe(0)
})

test('it turns only while a space runs', () => {
  const { sphere } = open(spaces('running', 'idle'))
  expect(run(300)).toBe(300)
  sphere.show(spaces('idle', 'idle'), undefined)
  expect(run()).toBeLessThan(600)
  expect(waiting()).toBe(0)
})

test('nothing is drawn while the window is hidden, behind another, or the ball is scrolled away', () => {
  open(spaces('running'))
  run(20)
  const stops = (change: () => void) => {
    change()
    run()
    expect(waiting()).toBe(0)
  }
  const goesOn = (change: () => void) => {
    change()
    expect(run(200)).toBe(200)
  }
  const visibility = (to: boolean) => ((hidden = to), document.dispatchEvent(new Event('visibilitychange')))
  const focus = (to: boolean) => ((focused = to), window.dispatchEvent(new Event(to ? 'focus' : 'blur')), vi.advanceTimersByTime(1))
  stops(() => visibility(true))
  goesOn(() => visibility(false))
  stops(() => focus(false))
  goesOn(() => focus(true))
  stops(() => scrolled(false))
  goesOn(() => scrolled(true))
})

test('hidden stops at once, without a last frame', () => {
  open(spaces('running'))
  run(20)
  hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  expect(waiting()).toBe(0)
})

test('taken away, it leaves no frame, observer, listener or canvas', () => {
  const { sphere, box } = open(spaces('running'))
  run(20)
  expect(box.querySelector('canvas')).not.toBeNull()
  unmount!()
  expect(waiting()).toBe(0)
  expect(watching).toBe(0)
  expect(box.querySelector('canvas')).toBeNull()
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
  sphere.show(spaces('needs'), undefined)
  vi.advanceTimersByTime(100)
  expect(waiting()).toBe(0)
})

test('Reduce Motion: a change is drawn once, as it is, and no frame is ever asked for', () => {
  reduce = true
  const { sphere } = open(spaces('running', 'idle'))
  expect(waiting()).toBe(0)
  expect(drawn.glows).toBe(1)
  const pictures = drawn.pictures
  sphere.show(spaces('idle', 'needs'), undefined)
  expect(waiting()).toBe(0)
  expect(drawn.pictures).toBe(pictures + 1)
  expect(drawn.glows).toBe(0)
  expect(drawn.discs.some((d) => d.colour === css.outlineColor)).toBe(true)
})

test('Reduce Motion turned on while it turns stops it', () => {
  open(spaces('running'))
  run(20)
  reduce = true
  motionChanged.forEach((changed) => changed())
  expect(waiting()).toBe(0)
})

test('it finds the space near the pointer, and none away from them', () => {
  const { sphere } = open(spaces('needs', 'idle'))
  run()
  const dot = where(sphere, 'space-0')!
  expect(sphere.at(dot.x, dot.y)).toBe('space-0')
  expect(sphere.at(2, 2)).toBeUndefined()
  // A finger reaches further than a pointer.
  const beside = [-1, 1].map((way) => dot.x + way * 21).find((x) => !sphere.at(x, dot.y))!
  expect(sphere.at(beside, dot.y, true)).toBe('space-0')
})

test('one that is doing something is found from the far side too, however close to another', () => {
  const all = spaces('needs', 'reply', 'reply', 'reply', 'needs', 'reply', 'needs', 'reply', 'reply', 'needs')
  const { sphere } = open(all, 88)
  run()
  expect(all.filter(({ id }) => !where(sphere, id, 1))).toEqual([])
})

test("a highlighted space on the far side turns to the front, and pointing at the ball holds it still", () => {
  const all = spaces(...Array.from({ length: 12 }, () => 'idle' as const))
  const { sphere } = open(all)
  run()
  const label = document.createElement('div')
  sphere.label(label)
  for (const { id } of all) {
    sphere.show(all, id)
    run()
    expect(waiting()).toBe(0)
    // Brought round, it's in front of anything behind it: it's what the pointer finds there.
    const dot = where(sphere, id)!
    expect(dot.x).toBeGreaterThan(200)
    expect(sphere.at(dot.x, dot.y)).toBe(id)
  }
  sphere.show(spaces('running', 'idle'), undefined)
  run(40)
  sphere.pointer(true)
  run()
  expect(waiting()).toBe(0)
  sphere.pointer(false)
  expect(run(200)).toBe(200)
})

test("a small ball's label is beside its dot, or over the whole ball where there's no room, and never past what shows", () => {
  const all = spaces('needs', 'reply', 'running', 'idle')
  const { sphere } = open(all, 88)
  resize(700, 88)
  const label = document.createElement('div')
  sphere.label(label)
  const placed = (id: string) => {
    sphere.show(all, id)
    run()
    return label.style
  }
  const bottomOfLabel = () => Number.parseFloat(label.style.top)
  for (const { id } of all) expect(placed(id).transform).toBe('translate(0%, -50%)')
  resize(320, 88)
  for (const { id } of all) {
    expect(placed(id).transform).toMatch(/^translate\(-[\d.]+%, max\(-100%, -[\d.]+px\)\)$/)
    expect(bottomOfLabel()).toBeLessThanOrEqual(Math.min(...drawn.discs.filter((d) => !d.round).map((d) => d.y - d.r)))
    // At most the padding over the box, whatever its height.
    expect(Number(/, (-[\d.]+)px\)/.exec(label.style.transform)![1])).toBeCloseTo(-bottomOfLabel() - 16, 1)
  }
})

test('the ball is as large as its box in every frame, and another screen makes it sharp again', () => {
  const { box } = open(spaces('idle'))
  run()
  const widest = () => Math.max(...drawn.discs.map((d) => d.x)) - SPHERE_SIDE / 2
  const lowest = () => Math.max(...drawn.discs.map((d) => d.y + d.r))
  const large = widest()
  // As its box glides there and back (inbox.css), drawn with each step and not a frame later.
  for (const height of [264, 230, 180, 120, 88, 120, 180, 264]) {
    resize(400, height)
    expect(lowest()).toBeLessThan(height)
    expect(widest() / large).toBeCloseTo(height / SPHERE_SIDE, 1)
    run(1)
    expect(lowest()).toBeLessThan(height)
  }
  resize(400, 88)
  run()
  expect(waiting()).toBe(0)

  const canvas = box.querySelector('canvas')!
  expect(canvas.width).toBe(SPHERE_SIDE)
  vi.stubGlobal('devicePixelRatio', 2)
  ratio.listeners.at(-1)!()
  expect(canvas.width).toBe(SPHERE_SIDE * 2)
  run()
  expect(waiting()).toBe(0)
})

test('a canvas that fails while drawing goes away by itself', () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(
    () => ({ ...fakeContext(), clearRect: () => { throw new Error('lost') } }) as never,
  )
  const { box } = open(spaces('running'))
  expect(warned).toHaveBeenCalledOnce()
  expect(box.querySelector('canvas')).toBeNull()
  expect(waiting()).toBe(0)
})
