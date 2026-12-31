// @vitest-environment jsdom
// The setup screen a brand-new install opens to: intro, Pick your AI, Where to start when there's something to import,
// then the app; all skippable.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatInfo, ClientMessage, DetectedSetup, EngineAccounts, EngineInfo, FirstRunState } from '@kothar/core/shared'
import { INSTALL_WORDS, READY_TO_USE, retireSetupKeys } from './setup-parts.tsx'
import mainSource from './main.tsx?raw'
import { FORM_MS, resetRing } from './intro-field.ts'
import { RING } from './intro-ring.ts'
import { resetIdleGate } from './idle-gate.ts'
import { introNews, resetIntroNews } from './intro-news.ts'
import { receiveSuggestions, resetSuggestions } from './import-projects.tsx'
import { useSetupGate } from './setup-gate.ts'
import { Progress } from './sign-in-again.tsx'
import { INTRO_TIMES, introPlayed, RING_WAIT_MS, SetupScreen, START_STEP, WELCOME, type SetupStep } from './setup-screen.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  resetSuggestions()
  resetRing()
  localStorage.clear()
  sessionStorage.clear()
  // jsdom has no canvas: the particles find no 2D context and draw nothing.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const engine = (change: Partial<EngineInfo>): EngineInfo =>
  ({ id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true, ...change }) as EngineInfo
const readyEngine = engine({})
const missingEngine = engine({ id: 'alpha', name: 'Alpha', installed: false, install: 'npm i -g alpha', about: 'By Alpha Inc. Works with an Alpha account.', needs: { name: 'Node.js', url: 'https://nodejs.org' } })
const agent = engine({ id: 'acp-x', name: 'X agent', installed: false, detail: 'x not found', acp: { id: 'acp-x', name: 'X agent', command: 'x', args: [], env: {} } })
const home = { id: 'main', name: 'Home', folders: [], files: [], engine: 'fake', archived: false, extension: 'home' } as unknown as ChatInfo

type ShowOptions = { start?: SetupStep; engines?: EngineInfo[]; accounts?: EngineAccounts[]; chats?: ChatInfo[]; canImport?: boolean; setup?: FirstRunState }

function show({ start, engines = [readyEngine], accounts = [], chats = [home], canImport = false, setup }: ShowOptions = {}) {
  const sent: ClientMessage[] = []
  const actions = { close: vi.fn(), openSettings: vi.fn(), ...(canImport && { importProjects: vi.fn() }) }
  const draw = (engines: EngineInfo[], open = true, now = accounts) => {
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <MotionConfig transition={{ duration: 0 }}>
            <Tooltip.Provider>
              <SetupScreen open={open} start={start} engines={engines} accounts={now} chats={chats} setup={setup} connected send={(m) => sent.push(m)} {...actions} />
            </Tooltip.Provider>
          </MotionConfig>
        </LazyMotion>,
      ),
    )
  }
  draw(engines)
  return { sent, draw, ...actions }
}

const screen = () => document.querySelector<HTMLElement>('[data-setup-screen]')!
const title = () => screen().querySelector('h2')?.textContent
const intro = () => screen().querySelector('[data-intro]')
const button = (text: string) => [...screen().querySelectorAll('button')].find((b) => b.textContent?.startsWith(text))
const click = (b: HTMLElement | undefined) => act(() => b!.click())
const settle = (ms = 50) => act(() => new Promise((resolve) => setTimeout(resolve, ms)))

const phase = () => intro()?.getAttribute('data-phase')
const prompt = () => screen().querySelector('[data-intro-prompt]')
const press = (key: string) => act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key })))
/** The ring's shortest stay, the engines known; it breaks up at the end of it. */
const ringOver = () => act(async () => vi.advanceTimersByTime(RING.least))
const space = { id: 's1', name: 'kothar', folders: [], files: [], engine: 'fake', archived: false } as unknown as ChatInfo

test('opens on the intro: the heading once the K has settled, the prompt a beat later, then it waits for a key', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { close } = show()
  // The welcome is the dialog's title from the start, for screen readers; it shows after the K and its light pass.
  expect(title()).toBe(WELCOME.title)
  expect(phase()).toBe('forming')
  await ringOver()
  await act(async () => vi.advanceTimersByTime(FORM_MS))
  expect(phase()).toBe('forming')
  await act(async () => vi.advanceTimersByTime(INTRO_TIMES.title - FORM_MS))
  expect(phase()).toBe('title')
  expect(prompt()?.getAttribute('aria-hidden')).toBe('true')
  await act(async () => vi.advanceTimersByTime(INTRO_TIMES.prompt - INTRO_TIMES.title))
  expect(phase()).toBe('ready')
  expect(prompt()?.textContent).toBe('Press any key to continue')
  expect(prompt()?.getAttribute('aria-hidden')).toBe('false')
  // No timer moves it on: it waits for a key.
  await act(async () => vi.advanceTimersByTime(60_000))
  expect(title()).toBe(WELCOME.title)
  expect(close).not.toHaveBeenCalled()
})

test('intro: shows only the mark, the welcome and its prompt, with no Skip setup or step dots', async () => {
  show({ engines: [missingEngine] })
  expect(button('Skip setup')).toBeUndefined()
  expect(screen().querySelector('[aria-label="Setup steps"]')).toBeNull()
  expect(screen().querySelectorAll('button')).toHaveLength(0)
  press(' ')
  expect(phase()).toBe('ready')
  expect(button('Skip setup')).toBeUndefined()
  // On the steps after it, the one way past is Skip for now (no AI is ready yet).
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
  expect(button('Skip for now')).toBeTruthy()
})

test('the step dots sit with the step, over its heading, not apart in the top bar', async () => {
  show({ start: 'ai', canImport: true })
  answer(['kothar'], emptySetup)
  const dots = screen().querySelector('[aria-label="Setup steps"]')!
  const section = dots.closest('section')!
  expect(section).not.toBeNull()
  expect(section.querySelector('h2')?.textContent).toBe('Pick your AI')
  expect(dots.nextElementSibling?.querySelector('h2')).not.toBeNull()
  expect(dots.querySelector('[aria-current="step"]')).toBe(dots.firstElementChild)
  click(button('Continue'))
  await settle()
  const next = screen().querySelector('[aria-label="Setup steps"]')!
  expect(next.closest('section')?.querySelector('h2')?.textContent).toBe(START_STEP.title)
  expect(next.querySelector('[aria-current="step"]')).toBe(next.children[1])
})

test('intro: Esc is any key: it finishes the intro, then goes on to setup, never skipping it', async () => {
  const { close } = show()
  // From the focused screen, so it reaches the dialog's own Esc handling as a real key press does.
  const esc = () => act(() => screen().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  esc()
  expect(close).not.toHaveBeenCalled()
  expect(phase()).toBe('ready')
  esc()
  await settle()
  expect(close).not.toHaveBeenCalled()
  expect(title()).toBe('Pick your AI')
  // On the steps, Esc still closes setup as skipped, as Skip for now does.
  esc()
  expect(close).toHaveBeenCalledWith(false)
})

test('intro: a key jumps to the finished screen and another goes on', async () => {
  const { close } = show()
  press('Tab')
  expect(phase()).toBe('forming')
  press(' ')
  expect(phase()).toBe('ready')
  expect(prompt()?.textContent).toBe(WELCOME.prompt)
  act(() => window.dispatchEvent(new PointerEvent('pointerdown')))
  await settle()
  expect(title()).toBe('Pick your AI')
  expect(close).not.toHaveBeenCalled()
})

test('intro: a key once the engines are known but setup is done goes straight into the workspace, with no second key', async () => {
  const { close } = show({ chats: [home, space] })
  press(' ')
  await settle()
  expect(close).toHaveBeenCalledWith(true)
  expect(button('Skip setup')).toBeUndefined()
})

test('intro: setup done, it shows no prompt and goes into the workspace by itself half a second after the K settles', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { close } = show({ chats: [home, space] })
  // The welcome comes in under the light; the prompt never does.
  await ringOver()
  await act(async () => vi.advanceTimersByTime(INTRO_TIMES.early))
  expect(phase()).toBe('title')
  expect(prompt()?.getAttribute('aria-hidden')).toBe('true')
  await act(async () => vi.advanceTimersByTime(INTRO_TIMES.go - INTRO_TIMES.early - 1))
  expect(close).not.toHaveBeenCalled()
  expect(prompt()?.getAttribute('aria-hidden')).toBe('true')
  await act(async () => vi.advanceTimersByTime(1))
  vi.useRealTimers()
  await settle()
  expect(close).toHaveBeenCalledWith(true)
  expect(INTRO_TIMES.go - FORM_MS).toBeGreaterThanOrEqual(1100)
})

test('intro: while the engines are not known the ring stays; once they are it breaks up, and the intro goes on by itself', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { close, draw } = show({ engines: [], chats: [home, space] })
  await act(async () => vi.advanceTimersByTime(RING_WAIT_MS - 1000))
  expect(phase()).toBe('forming')
  draw([readyEngine])
  await act(async () => vi.advanceTimersByTime(INTRO_TIMES.early))
  expect(phase()).toBe('title')
  expect(close).not.toHaveBeenCalled()
  await act(async () => vi.advanceTimersByTime(INTRO_TIMES.go - INTRO_TIMES.early))
  vi.useRealTimers()
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})

test('intro: a core that never lists its engines does not keep the ring for ever: the K comes, and the prompt', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { close, draw } = show({ engines: [], chats: [home, space] })
  await act(async () => vi.advanceTimersByTime(RING_WAIT_MS))
  await act(async () => vi.advanceTimersByTime(INTRO_TIMES.prompt))
  expect(phase()).toBe('ready')
  expect(prompt()?.getAttribute('aria-hidden')).toBe('false')
  expect(close).not.toHaveBeenCalled()
  draw([readyEngine])
  vi.useRealTimers()
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})

test('intro under reduced motion, setup done: the same rule, no prompt and on by itself', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { close } = show({ chats: [home, space] })
  await ringOver()
  await act(async () => vi.advanceTimersByTime(INTRO_TIMES.reduced.go - 1))
  expect(close).not.toHaveBeenCalled()
  expect(prompt()?.getAttribute('aria-hidden')).toBe('true')
  await act(async () => vi.advanceTimersByTime(1))
  vi.useRealTimers()
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})

test('intro: a returning user whose engine is signed out or not installed goes into the workspace, where its banner fixes it', async () => {
  for (const engines of [[engine({ signedIn: false })], [missingEngine]]) {
    const { close } = show({ engines, chats: [home, space] })
    press(' ')
    press(' ')
    await settle()
    expect(close).toHaveBeenCalledWith(true)
    act(() => root.unmount())
    root = createRoot(container)
  }
})

test('intro: with every engine off, the key goes to setup even if a space exists', async () => {
  const { close } = show({ engines: [engine({ enabled: false })], chats: [home, space] })
  press(' ')
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
  expect(close).not.toHaveBeenCalled()
})

test('intro: a new user whose engine is signed out still gets setup', async () => {
  const { close } = show({ engines: [engine({ signedIn: false })], chats: [home] })
  press(' ')
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
  expect(close).not.toHaveBeenCalled()
})

test('intro: a key before the engines are known says it is looking, then goes on once they are', async () => {
  const { draw, close } = show({ engines: [], chats: [home, space] })
  press(' ')
  press(' ')
  expect(prompt()?.textContent).toBe(WELCOME.looking)
  expect(close).not.toHaveBeenCalled()
  draw([readyEngine])
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})

test('intro under reduced motion: everything fades in early, and it still waits for a key', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { close } = show()
  await ringOver()
  await act(async () => vi.advanceTimersByTime(INTRO_TIMES.reduced.prompt))
  expect(phase()).toBe('ready')
  await act(async () => vi.advanceTimersByTime(60_000))
  expect(close).not.toHaveBeenCalled()
  vi.useRealTimers()
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
})

// The exit: the intro in reverse. These give the field a canvas that draws nothing and run its frames by hand.
const fakeContext = () =>
  new Proxy({ isPointInPath: () => true, createLinearGradient: () => ({ addColorStop() {} }) } as Record<string, unknown>, {
    get: (target, key) => (key in target ? target[key as string] : () => {}),
    set: () => true,
  }) as unknown as CanvasRenderingContext2D

function withParticles() {
  let clock = 0
  let next = 0
  const frames = new Map<number, FrameRequestCallback>()
  vi.stubGlobal('Path2D', class {})
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++next, callback)
    return next
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(() => fakeContext() as never)
  /** Runs frames for `ms`, 16 ms apart. */
  const run = (ms: number) =>
    act(() => {
      const until = clock + ms
      while (clock < until) {
        clock += 16
        const pending = [...frames.values()]
        frames.clear()
        for (const frame of pending) frame(clock)
      }
    })
  return { run, running: () => frames.size > 0 }
}

const canvas = () => screen()?.querySelector('[data-intro-canvas]') ?? null
const section = () => screen().querySelector('section')!

test('exit into setup: the K and the words break into dots, Pick your AI comes in under them, then the canvas is gone', async () => {
  const particles = withParticles()
  const { close } = show({ engines: [missingEngine] })
  expect(canvas()).not.toBeNull()
  press(' ')
  press(' ')
  await settle()
  // The dots gather on the first step while it's held: there to be measured, not yet seen or clickable.
  expect(title()).toBe('Pick your AI')
  expect(section().hasAttribute('inert')).toBe(true)
  expect(canvas()).not.toBeNull()
  particles.run(1400)
  await settle()
  expect(section().hasAttribute('inert')).toBe(false)
  // Over: no canvas, and no frame asked for. Nothing idles behind setup.
  expect(canvas()).toBeNull()
  expect(particles.running()).toBe(false)
  particles.run(5000)
  expect(particles.running()).toBe(false)
  expect(close).not.toHaveBeenCalled()
})

test('exit into the app: the screen gives way once the dots have drawn its lines, then nothing is left running', async () => {
  const particles = withParticles()
  const { close } = show({ chats: [home, space] })
  press(' ')
  await settle()
  expect(close).not.toHaveBeenCalled()
  expect(screen().querySelector('[data-intro][data-exit]')).not.toBeNull()
  particles.run(1400)
  await settle()
  expect(close).toHaveBeenCalledWith(true)
  expect(particles.running()).toBe(false)
})

test('a key during the exit jumps to its end: the next screen at once, and the canvas gone', async () => {
  const particles = withParticles()
  show({ engines: [missingEngine] })
  press(' ')
  press(' ')
  await settle()
  particles.run(100)
  expect(canvas()).not.toBeNull()
  press('Enter')
  await settle()
  expect(title()).toBe('Pick your AI')
  expect(section().hasAttribute('inert')).toBe(false)
  expect(canvas()).toBeNull()
  expect(particles.running()).toBe(false)
  // Into the app, the same: the key closes the screen straight away.
  act(() => root.unmount())
  root = createRoot(container)
  sessionStorage.clear()
  const again = withParticles()
  const { close } = show({ chats: [home, space] })
  press(' ')
  again.run(50)
  expect(close).not.toHaveBeenCalled()
  act(() => window.dispatchEvent(new PointerEvent('pointerdown')))
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})

test('exit under reduced motion: no particles, a plain crossfade straight to the next screen', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
  const particles = withParticles()
  show({ engines: [missingEngine] })
  press(' ')
  press(' ')
  // Straight on, with nothing held for dots to gather on, and no canvas after the intro.
  expect(screen().querySelector('[data-intro][data-exit]')).toBeNull()
  await settle()
  expect(title()).toBe('Pick your AI')
  expect(section().hasAttribute('inert')).toBe(false)
  expect(canvas()).toBeNull()
  expect(particles.running()).toBe(false)
  act(() => root.unmount())
  root = createRoot(container)
  const { close } = show({ chats: [home, space] })
  press(' ')
  press(' ')
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})

test('Settings opened from setup and closed again: back on the same step, with no intro and no fade in', async () => {
  // A new user (no space yet) with no agent ready, so the intro goes on to Pick your AI.
  const { draw, openSettings, close } = show({ engines: [agent], chats: [home], canImport: true })
  answer(['kothar'], emptySetup)
  press(' ')
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
  click(button('Edit agent…'))
  expect(openSettings).toHaveBeenCalledWith('engines', 'setting-engine-acp-x')
  // main closes the screen while Settings shows, then opens it again. Signed in meanwhile, it still doesn't leave.
  draw([agent], false)
  // Its slow fade out runs to the end, so it really goes.
  await vi.waitFor(() => expect(document.querySelector('[data-setup-screen]')).toBeNull(), { timeout: 3000 })
  draw([readyEngine])
  expect(intro()).toBeNull()
  expect(title()).toBe('Pick your AI')
  expect(screen().style.opacity).toBe('1')
  await settle()
  expect(close).not.toHaveBeenCalled()
  // A step further on is kept too.
  click(button('Continue'))
  await settle()
  expect(title()).toBe(START_STEP.title)
  draw([readyEngine], false)
  await vi.waitFor(() => expect(document.querySelector('[data-setup-screen]')).toBeNull(), { timeout: 3000 })
  draw([readyEngine])
  expect(intro()).toBeNull()
  expect(title()).toBe(START_STEP.title)
})

test('Pick your AI: Skip for now while none is ready, Continue once one is', async () => {
  const { draw, close } = show({ start: 'ai', engines: [missingEngine] })
  expect(button('Skip for now')).toBeTruthy()
  click(button('Set up'))
  // The whole command on one line, never broken inside a word: wider than its card, it scrolls sideways and fades
  // at the edge; Copy copies it all.
  const command = screen().querySelector<HTMLElement>('[data-install-command] code')!
  expect(command.textContent).toBe('npm i -g alpha')
  expect(command.className).not.toMatch(/truncate|wrap-break-word|inline-block/)
  expect(command.className).toMatch(/\bwhitespace-pre\b/)
  expect(command.className).toMatch(/\boverflow-x-auto\b/)
  expect(command.className).toMatch(/\bedge-fade\b/)
  expect(command.querySelectorAll('.inline-block')).toHaveLength(0)
  // Continue and the buttons beside it stay in reach on a short window: pinned to the bottom, on a solid page colour.
  const actions = screen().querySelector<HTMLElement>('[data-setup-actions]')!
  expect(actions.className).toMatch(/\bsticky\b/)
  expect(actions.className).toMatch(/\bbottom-0\b/)
  expect(actions.className).toMatch(/\bbg-bg-solid\b/)
  expect(actions.textContent).toContain('Skip for now')
  draw([missingEngine, readyEngine])
  click(button('Continue'))
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})



test('Pick your AI: Enter on the screen goes on once an AI is Ready, and leaves a focused button its own Enter', async () => {
  const { draw, close, openSettings } = show({ start: 'ai', engines: [missingEngine] })
  const enter = (on: HTMLElement) => act(() => void on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  // Nothing ready: Enter does nothing (Skip for now is a choice to make by hand).
  enter(screen())
  await settle()
  expect(close).not.toHaveBeenCalled()
  draw([readyEngine])
  // On a focused button, Enter is that button's: no Continue.
  enter(button('Check again')!)
  await settle()
  expect(close).not.toHaveBeenCalled()
  expect(openSettings).not.toHaveBeenCalled()
  enter(screen())
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})

test('the only AI that can run is picked already: Continue turns it on and goes on', async () => {
  const off = { ...readyEngine, enabled: false }
  const { sent, draw, close } = show({ start: 'ai', engines: [missingEngine, off] })
  const card = () => screen().querySelector<HTMLElement>('li[aria-label="Fake"]')!
  expect(card().textContent).toContain(READY_TO_USE)
  expect(card().textContent).toContain('✓')
  expect(button('Turn on')).toBeUndefined()
  expect(sent.filter((m) => m.type === 'engine.setEnabled')).toEqual([])
  // Two that can run: the user picks.
  draw([off, engine({ id: 'beta', name: 'Beta', enabled: false })])
  expect(card().textContent).not.toContain('✓')
  expect([...screen().querySelectorAll('button')].filter((b) => b.textContent === 'Turn on')).toHaveLength(2)
  expect(button('Skip for now')).toBeTruthy()
  draw([missingEngine, off])
  click(button('Continue'))
  await settle()
  expect(sent).toContainEqual({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  expect(close).toHaveBeenCalledWith(true)
})

test('Esc never turns on the AI that was picked', async () => {
  const { sent, close } = show({ start: 'ai', engines: [{ ...readyEngine, enabled: false }] })
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await settle()
  expect(close).toHaveBeenCalledWith(false)
  expect(sent.filter((m) => m.type === 'engine.setEnabled')).toEqual([])
})

test('Turn on stands where the tick will, so turning an AI on adds and takes no row', () => {
  const other = engine({ id: 'beta', name: 'Beta', enabled: false })
  const { draw } = show({ start: 'ai', engines: [{ ...readyEngine, enabled: false }, other] })
  const card = () => screen().querySelector<HTMLElement>('ul[aria-label="Engines"] > li')!
  expect(card().children).toHaveLength(1)
  expect(button('Turn on')!.parentElement).toBe(card().firstElementChild)
  draw([readyEngine, other])
  expect(card().children).toHaveLength(1)
  expect(card().firstElementChild!.lastElementChild!.textContent).toBe('✓')
})

test('Pick your AI has one way past, not two: Skip for now, and no Skip setup in the corner', async () => {
  const { close, draw } = show({ start: 'ai', engines: [missingEngine] })
  const skips = [...screen().querySelectorAll('button')].filter((b) => /skip/i.test(b.textContent ?? ''))
  expect(skips.map((b) => b.textContent)).toEqual(['Skip for now'])
  expect(button('Continue')).toBeUndefined()
  expect(screen().textContent).toContain('Pick one to set up.')
  draw([readyEngine])
  expect(screen().textContent).toContain('Turn on one.')
  expect(button('Skip for now')).toBeUndefined()
  expect(button('Continue')).toBeTruthy()
  draw([missingEngine])
  click(button('Skip for now'))
  await settle()
  expect(close).toHaveBeenCalled()
})

test('a Not installed card is never a dead end: it says what to do and offers the way', () => {
  const bare = engine({ id: 'bare', name: 'Bare', installed: false })
  const { openSettings } = show({ start: 'ai', engines: [missingEngine, agent, bare] })
  const card = (name: string) => screen().querySelector<HTMLElement>(`li[aria-label="${name}"]`)!
  // Whose AI it is, and Set up, which opens how to install it (below).
  expect(card('Alpha').textContent).toContain('By Alpha Inc. Works with an Alpha account.')
  expect([...card('Alpha').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Set up'])
  // An ACP agent whose command isn't found: what detection said, and the way to its row in Settings.
  expect(card('X agent').textContent).toContain('x not found')
  expect(card('X agent').textContent).toContain(INSTALL_WORDS.agent)
  const edit = [...card('X agent').querySelectorAll('button')].find((b) => b.textContent === 'Edit agent…')!
  click(edit)
  expect(openSettings).toHaveBeenCalledWith('engines', 'setting-engine-acp-x')
  // Neither: still a line saying what to do, with Check again beside the cards.
  expect(card('Bare').textContent).toContain(INSTALL_WORDS.other)
  expect(button('Check again')).toBeTruthy()
})

test('cards start closed; Set up opens one at a time on how to install it, step by step', async () => {
  const beta = engine({ id: 'beta', name: 'Beta', installed: false, install: 'curl beta | bash' })
  const accounts = { engine: 'beta', active: 'default', apiKeys: true, accounts: [{ id: 'default', kind: 'login', signedIn: false }] } as EngineAccounts
  show({ start: 'ai', engines: [missingEngine, beta], accounts: [accounts] })
  const card = (name: string) => screen().querySelector<HTMLElement>(`li[aria-label="${name}"]`)!
  const setUp = (name: string) => card(name).querySelector<HTMLButtonElement>('button[aria-expanded]')!
  const commands = () => [...screen().querySelectorAll('[data-install-command] code')].map((c) => c.textContent)
  expect(commands()).toEqual([])
  expect(screen().querySelector('.text-amber')).toBeNull()

  click(setUp('Alpha'))
  expect(commands()).toEqual(['npm i -g alpha'])
  expect(setUp('Alpha').getAttribute('aria-expanded')).toBe('true')
  expect(document.getElementById(setUp('Alpha').getAttribute('aria-controls')!)).not.toBeNull()
  const steps = [...card('Alpha').querySelectorAll('ol li')].map((li) => li.textContent)
  expect(steps).toEqual([
    '1.Install Node.js, if you don’t have it.',
    '2.Open the Terminal app.',
    '3.Paste this and press Return.npm i -g alpha',
    '4.Come back here. Kothar checks by itself.',
  ])
  expect(card('Alpha').querySelector('a')!.href).toBe('https://nodejs.org/')
  expect(card('Alpha').textContent).not.toContain('API key')

  // Opening another closes it; Close leaves none.
  click(setUp('Beta'))
  await vi.waitFor(() => expect(commands()).toEqual(['curl beta | bash']))
  expect(card('Beta').querySelectorAll('ol li')).toHaveLength(3)
  expect(card('Beta').textContent).toContain('Have an API key instead?')
  click(setUp('Beta'))
  await vi.waitFor(() => expect(commands()).toEqual([]))
})

test('back in the window, Kothar checks by itself: while no AI is ready, and while a card is open', async () => {
  const { sent } = show({ start: 'ai', engines: [readyEngine, missingEngine] })
  const checks = () => sent.filter((m) => m.type === 'engines.detect').length
  const back = () => act(() => void window.dispatchEvent(new Event('focus')))
  back()
  expect(checks()).toBe(0)
  click(button('Set up'))
  back()
  expect(checks()).toBe(1)
})

test('Sign in… on a card signs in right there and turns the engine on; the card shows each step, then Ready', async () => {
  await Progress.late.start()
  const signedOut = engine({ id: 'claude-code', name: 'Claude Code', enabled: false, signedIn: false })
  const accounts: EngineAccounts = { engine: 'claude-code', active: 'default', apiKeys: true, accounts: [{ id: 'default', kind: 'login', signedIn: false }] }
  const { sent, draw, openSettings } = show({ start: 'ai', engines: [signedOut], accounts: [accounts] })
  const card = () => screen().querySelector<HTMLElement>('li[aria-label="Claude Code"]')!
  click(button('Sign in…'))
  expect(sent).toEqual([
    { type: 'engine.setEnabled', engine: 'claude-code', enabled: true },
    { type: 'account.signInAgain', engine: 'claude-code', accountId: 'default' },
  ])
  expect(openSettings).not.toHaveBeenCalled()
  const on = { ...signedOut, enabled: true }
  const during = (login: EngineAccounts['login']) => draw([on], true, [{ ...accounts, login: { accountId: 'default', ...login } }])
  during({})
  expect(card().textContent).toContain('Opening the sign-in page…')
  during({ url: 'https://example.test/sign-in' })
  expect(card().querySelector('a[href="https://example.test/sign-in"]')).not.toBeNull()
  expect(card().querySelector('input[aria-label="Sign-in code"]')).not.toBeNull()
  sent.length = 0
  click(button('Cancel'))
  expect(sent).toEqual([{ type: 'account.cancelLogin', engine: 'claude-code' }])
  during({ error: 'Signing in took too long.' })
  expect(card().querySelector('[role="alert"]')!.textContent).toContain('Signing in took too long.')
  // Failed: why, and one press starts it over.
  expect(button('Dismiss')).toBeTruthy()
  sent.length = 0
  click(button('Try again'))
  expect(sent).toEqual([{ type: 'account.signInAgain', engine: 'claude-code', accountId: 'default' }])
  draw([on], true, [{ ...accounts, accounts: [{ id: 'default', kind: 'login', signedIn: true, label: 'me@home.test' }] }])
  expect(card().textContent).toContain('Ready')
  expect(button('Sign in…')).toBeUndefined()
  expect(button('Continue')).toBeTruthy()
})

test('an engine that takes only a key, or asks which provider first, opens its accounts instead of a sign-in that would fail', () => {
  const accounts = (id: string, change: Partial<EngineAccounts>): EngineAccounts => ({ engine: id, active: 'default', apiKeys: true, accounts: [{ id: 'default', kind: 'login', signedIn: false }], ...change })
  const { sent, openSettings } = show({
    start: 'ai',
    engines: [engine({ id: 'keys', name: 'Keys', signedIn: false, detail: 'Run keys in a terminal and sign in' }), engine({ id: 'many', name: 'Many', signedIn: false })],
    accounts: [accounts('keys', { keysOnly: true }), accounts('many', { providers: [] })],
  })
  expect(button('Sign in…')).toBeUndefined()
  expect(screen().textContent).toContain('Run keys in a terminal and sign in')
  click(button('Add an API key…'))
  expect(openSettings).toHaveBeenLastCalledWith('accounts', 'accounts-keys')
  click(button('Add account…'))
  expect(openSettings).toHaveBeenLastCalledWith('accounts', 'accounts-many')
  expect(sent).toEqual([])
})

test('main opens it on the intro each time the app opens, from the first frame; reopened, it starts on Pick your AI', () => {
  expect(mainSource).toContain('const setupGate = useSetupGate(')
  expect(mainSource).toContain('const { open: setupScreen, setOpen: setSetupScreen } = setupGate')
  expect(mainSource).toContain('open={setupScreen && !(firstRun && defaultRefused) && !settingsOpen}')
  expect(mainSource).toContain('instant={!state.loaded}')
  expect(mainSource).toContain("start={setupAgain ? 'ai' : setupGate.start}")
  expect(mainSource).toContain("if (done) send({ type: 'setup.note', what: 'done' })")
  expect(mainSource).toContain('setup={state.workFolder.setup}')
  expect(mainSource).not.toMatch(/GetStarted|getStarted/)
})

test('the intro counts as played for this window once it shows, so a reload in the same window skips it', () => {
  sessionStorage.clear()
  expect(introPlayed()).toBe(false)
  show()
  expect(introPlayed()).toBe(true)
  act(() => root.unmount())
  root = createRoot(container)
  // A screen opened past the intro (reopened from Settings, say) doesn't count it.
  sessionStorage.clear()
  show({ start: 'ai' })
  expect(introPlayed()).toBe(false)
})

test('a restart once set up: the intro, then one key straight into the workspace', async () => {
  sessionStorage.clear()
  const { close } = show({ chats: [home, space] })
  expect(title()).toBe(WELCOME.title)
  press(' ')
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})

test('a restart after going through setup, with no space made: straight into the workspace while an engine is on', async () => {
  const { close } = show({ chats: [], setup: { done: true } })
  press(' ')
  press(' ')
  await settle()
  expect(close).toHaveBeenCalledWith(true)
  act(() => root.unmount())
  root = createRoot(container)
  // Signed out, still the workspace: the banner signs it in there.
  const signedOut = show({ chats: [], setup: { done: true }, engines: [engine({ signedIn: false })] })
  press(' ')
  press(' ')
  await settle()
  expect(signedOut.close).toHaveBeenCalledWith(true)
  act(() => root.unmount())
  root = createRoot(container)
  // With every engine off, and nothing gone through, setup again.
  const again = show({ chats: [], engines: [engine({ enabled: false })] })
  press(' ')
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
  expect(again.close).not.toHaveBeenCalled()
})

test('an empty main folder always gets setup, even in a window that went through setup before', async () => {
  // What an earlier Kothar kept in the window's own storage: setup done, and the old Get started checklist closed.
  localStorage.setItem('kothar.setup.done', 'true')
  localStorage.setItem('kothar.getStarted.dismissed', 'true')
  // The main folder's settings.json says nothing of setup, and there's no space: it's a fresh one.
  const { close } = show({ chats: [home] })
  press(' ')
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
  expect(close).not.toHaveBeenCalled()
  // main drops those keys at launch.
  retireSetupKeys()
  expect(Object.keys(localStorage).filter((k) => k.startsWith('kothar.setup') || k.startsWith('kothar.getStarted'))).toEqual([])
  expect(mainSource).toMatch(/^retireSetupKeys\(\)$/m)
})

const listAsks = (sent: ClientMessage[]) => sent.filter((m) => m.type === 'marketplace.list').length
const dotCount = () => screen().querySelectorAll('[aria-label="Setup steps"] li').length
const dotsShown = () => !screen().querySelector('[aria-label="Setup steps"]')!.classList.contains('invisible')

test('setup with nothing to import is just Pick your AI: Continue lands in the app, with no Get extensions and no Marketplace ask', async () => {
  const { sent, close } = show()
  press(' ')
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
  // One step: nothing to count, so the dots keep their room but don't show.
  expect(dotCount()).toBe(1)
  expect(dotsShown()).toBe(false)
  click(button('Continue'))
  await settle()
  expect(close).toHaveBeenCalledWith(true)
  expect(screen()?.textContent ?? '').not.toContain('Get extensions')
  expect(listAsks(sent)).toBe(0)
  expect(sent.filter((m) => m.type === 'market.install')).toEqual([])
})

// Community extensions wait for Home's line, the Marketplace and Settings; another agent, for Settings → Engines.
test('setup asks only for an AI: no extensions switch, no Marketplace, no other agent, on any step', async () => {
  show({ start: 'ai', canImport: true })
  expect(screen().querySelector('[role="switch"]')).toBeNull()
  expect([...screen().querySelectorAll('[data-setup-actions] button')].map((b) => b.textContent)).toEqual(['Check again', 'Continue'])
  answer(['kothar'], emptySetup)
  const seen: string[] = []
  for (const go of ['Continue', '']) {
    seen.push(screen().textContent ?? '')
    if (go) click(button(go))
    await settle()
  }
  expect(seen.join(' ')).not.toMatch(/extensions|Install|Turn on…|Marketplace|another agent/i)
})

// Where do you want to start?: only when the import scan found something.
const suggestAsks = (sent: ClientMessage[]) => sent.filter((m) => m.type === 'projects.suggest').length
const foundSetup: DetectedSetup = {
  servers: [{ name: 'github', engines: ['claude-code'] } as unknown as DetectedSetup['servers'][number]],
  skills: [],
  instructions: [{ path: '/Users/me/.claude/CLAUDE.md', engines: ['claude-code'] } as unknown as DetectedSetup['instructions'][number]],
  commands: [],
}
const answer = (folders: string[], setup: DetectedSetup | undefined) =>
  act(() =>
    receiveSuggestions({
      type: 'projects.suggested',
      folders: folders.map((name) => ({ path: `/Users/me/${name}`, name, engines: ['claude-code'], at: '2026-12-01T00:00:00Z', git: true })),
      setup,
    } as never),
  )
const emptySetup: DetectedSetup = { servers: [], skills: [], instructions: [], commands: [] }

test('Where to start: shown right after Pick your AI when the scan found something, with two step dots', async () => {
  const { sent, close, importProjects } = show({ start: 'ai', canImport: true })
  // Asked once Pick your AI shows, on this Mac, so it's known by the end.
  expect(suggestAsks(sent)).toBe(1)
  answer(['kothar', 'site'], foundSetup)
  expect(dotCount()).toBe(2)
  expect(dotsShown()).toBe(true)
  click(button('Continue'))
  await settle()
  expect(close).not.toHaveBeenCalled()
  expect(title()).toBe(START_STEP.title)
  const dots = screen().querySelector('[aria-label="Setup steps"]')!
  expect(dots.children).toHaveLength(2)
  expect(dots.querySelector('[aria-current="step"]')).toBe(dots.children[1])
  // Two cards and nothing else: no Skip setup, no separate Skip.
  expect(button('Skip setup')).toBeUndefined()
  expect([...screen().querySelectorAll('button')].map((b) => b.textContent?.replace('›', ''))).toEqual([
    `${START_STEP.importTitle}Found 2 projects, 1 MCP server and your CLAUDE.md from your other agent apps.`,
    `${START_STEP.newTitle}${START_STEP.newDetail}`,
  ])
  expect(button(START_STEP.importTitle)!.hasAttribute('data-primary')).toBe(true)
  click(button(START_STEP.importTitle))
  expect(close).toHaveBeenCalledWith(true)
  expect(importProjects).toHaveBeenCalledOnce()
})

test('Where to start: Start new goes into the app as it is, with no space made and no New space box', async () => {
  const { sent, close, importProjects } = show({ start: 'start', canImport: true })
  answer([], foundSetup)
  const before = sent.length
  click(button(START_STEP.newTitle))
  expect(close).toHaveBeenCalledWith(true)
  expect(importProjects).not.toHaveBeenCalled()
  expect(sent.slice(before)).toEqual([])
})

test('Where to start: skipped when the scan found nothing; Pick your AI goes straight into the app, with no dots shown', async () => {
  const { sent, close } = show({ start: 'ai', canImport: true })
  answer([], emptySetup)
  expect(dotCount()).toBe(1)
  expect(dotsShown()).toBe(false)
  click(button('Continue'))
  await settle()
  expect(suggestAsks(sent)).toBe(1)
  expect(close).toHaveBeenCalledWith(true)
  expect(screen().textContent).not.toContain(START_STEP.title)
})

test('Where to start: waits for a late answer, then gives way to the app if it found nothing', async () => {
  const { close } = show({ start: 'ai', canImport: true })
  click(button('Continue'))
  await settle()
  expect(close).not.toHaveBeenCalled()
  expect(title()).toBe(START_STEP.title)
  answer([], emptySetup)
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})

test('setup never asks about Memory: no Pick your tools step, no Memory tile, on any step', async () => {
  show({ start: 'ai', canImport: true })
  answer(['kothar'], emptySetup)
  const seen: string[] = []
  for (const go of ['Continue', '']) {
    seen.push(screen().textContent ?? '')
    if (go) click(button(go))
    await settle()
  }
  expect(seen.join(' ')).not.toMatch(/Memory|Pick your tools/)
})

// Leaving setup for the app: the last step's text and lines break into dots that draw the app's lines, as the intro's
// exit does. jsdom lays nothing out, so every element gets a box, and an app sidebar edge sits under the screen.
function withLayout() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(40, 40, 300, 60))
  const sidebar = document.body.appendChild(document.createElement('aside'))
  sidebar.dataset.hairline = 'right'
}

test('hand-off: Start new breaks the step into dots that draw the app\'s lines, then the screen goes and the canvas with it', async () => {
  const particles = withParticles()
  withLayout()
  const { close, importProjects } = show({ start: 'start', canImport: true })
  answer([], foundSetup)
  expect(canvas()).toBeNull()
  click(button(START_STEP.newTitle))
  // Playing: the canvas is up, the step can't be clicked, and the screen is still there over the app.
  expect(canvas()).not.toBeNull()
  expect(section().hasAttribute('inert')).toBe(true)
  expect(particles.running()).toBe(true)
  expect(close).not.toHaveBeenCalled()
  // The dots have landed: the screen fades out over the app while the drawn lines hold.
  particles.run(800)
  await settle()
  expect(close).toHaveBeenCalledWith(true)
  expect(canvas()).not.toBeNull()
  // Then it's over well inside ~1.2 s: no canvas, no frame asked for, nothing idles behind the app.
  particles.run(500)
  await settle()
  expect(canvas()).toBeNull()
  expect(particles.running()).toBe(false)
  particles.run(5000)
  expect(particles.running()).toBe(false)
  expect(close).toHaveBeenCalledOnce()
  expect(importProjects).not.toHaveBeenCalled()
})

test('leaving without dots: the step’s words go before the screen’s ground does; with Reduce Motion it’s one short fade', async () => {
  // Fades that take their time, so the screen is still there to look at while it goes.
  const leave = (open: boolean) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <Tooltip.Provider>
            <SetupScreen open={open} start="ai" instant engines={[readyEngine]} accounts={[]} chats={[home]} connected send={() => {}} close={() => {}} openSettings={() => {}} />
          </Tooltip.Provider>
        </LazyMotion>,
      ),
    )
  const words = () => screen().querySelector<HTMLElement>('[data-setup-words]')!
  leave(true)
  expect(words().style.opacity).toBe('')
  leave(false)
  expect(words().style.opacity).toBe('0')
  expect(words().style.transition).toBe('opacity 120ms ease-out')
  // The ground hasn't begun to go.
  expect(screen().style.opacity).toBe('1')

  act(() => root.unmount())
  root = createRoot(container)
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
  leave(true)
  leave(false)
  expect(words().style.opacity).toBe('')
  await vi.waitFor(() => expect(screen()).toBeNull())
})

test('hand-off: Import from your setup plays it too, and the import opens over the app once it has', async () => {
  const particles = withParticles()
  withLayout()
  const { close, importProjects } = show({ start: 'start', canImport: true })
  answer(['kothar'], foundSetup)
  click(button(START_STEP.importTitle))
  expect(canvas()).not.toBeNull()
  expect(close).not.toHaveBeenCalled()
  expect(importProjects).not.toHaveBeenCalled()
  particles.run(800)
  await settle()
  expect(close).toHaveBeenCalledWith(true)
  expect(importProjects).not.toHaveBeenCalled()
  particles.run(500)
  await settle()
  expect(importProjects).toHaveBeenCalledOnce()
  expect(canvas()).toBeNull()
  expect(particles.running()).toBe(false)
})

test('hand-off: Continue on Pick your AI with nothing to import plays it into the app', async () => {
  const particles = withParticles()
  withLayout()
  const { close } = show({ start: 'ai', canImport: true })
  answer([], emptySetup)
  click(button('Continue'))
  expect(canvas()).not.toBeNull()
  expect(close).not.toHaveBeenCalled()
  // Nothing on the screen can be clicked mid-hand-off (with an AI ready there's no Skip setup).
  expect(button('Skip setup')).toBeUndefined()
  expect(button('Continue')!.closest('[inert]')).not.toBeNull()
  particles.run(1400)
  await settle()
  expect(close).toHaveBeenCalledWith(true)
  expect(canvas()).toBeNull()
  expect(particles.running()).toBe(false)
})

test('hand-off: a key or click jumps to its end: the app at once, the import opened, the canvas gone', async () => {
  const particles = withParticles()
  withLayout()
  const { close, importProjects } = show({ start: 'start', canImport: true })
  answer(['kothar'], foundSetup)
  click(button(START_STEP.importTitle))
  particles.run(100)
  expect(close).not.toHaveBeenCalled()
  press('Enter')
  await settle()
  expect(close).toHaveBeenCalledWith(true)
  expect(importProjects).toHaveBeenCalledOnce()
  expect(canvas()).toBeNull()
  expect(particles.running()).toBe(false)
  // A click does the same, from Start new.
  act(() => root.unmount())
  root = createRoot(container)
  resetSuggestions()
  const again = withParticles()
  const second = show({ start: 'start', canImport: true })
  answer([], foundSetup)
  click(button(START_STEP.newTitle))
  again.run(50)
  expect(second.close).not.toHaveBeenCalled()
  act(() => window.dispatchEvent(new PointerEvent('pointerdown')))
  await settle()
  expect(second.close).toHaveBeenCalledWith(true)
  expect(canvas()).toBeNull()
  expect(again.running()).toBe(false)
})

test('hand-off under reduced motion: no particles, a plain crossfade into the app, and the import opens at once', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
  const particles = withParticles()
  withLayout()
  const { close, importProjects } = show({ start: 'start', canImport: true })
  answer(['kothar'], foundSetup)
  click(button(START_STEP.importTitle))
  expect(close).toHaveBeenCalledWith(true)
  expect(importProjects).toHaveBeenCalledOnce()
  expect(canvas()).toBeNull()
  expect(particles.running()).toBe(false)
})

// A reload partway through setup: the window comes back on the step the user was on, not the one before it.
test('a reload on Where to start comes back on Where to start, and once setup closes a reload starts over', async () => {
  const { close } = show({ start: 'ai', canImport: true })
  answer(['kothar', 'site'], foundSetup)
  click(button('Continue'))
  await settle()
  expect(title()).toBe(START_STEP.title)

  // The reload: the intro has played in this window, so the gate decides where a fresh screen starts.
  act(() => root.unmount())
  resetSuggestions()
  root = createRoot(container)
  sessionStorage.setItem('kothar.intro.played', 'true')
  let start: SetupStep | undefined
  function Gate() {
    start = useSetupGate({ loaded: true, engines: [readyEngine], accounts: [], chats: [home], setup: undefined }).start
    return null
  }
  act(() => root.render(<Gate />))
  expect(start).toBe('start')
  show({ start, canImport: true })
  answer(['kothar', 'site'], foundSetup)
  expect(title()).toBe(START_STEP.title)

  // Gone through (or skipped), the step is forgotten: a later reload that still needs setup starts on Pick your AI.
  click(button(START_STEP.newTitle))
  act(() => root.unmount())
  root = createRoot(container)
  act(() => root.render(<Gate />))
  expect(start).toBe('ai')
  expect(close).not.toHaveBeenCalled()
})

test('intro: one key while the K forms draws all the core has said before the screen leaves for the workspace', async () => {
  resetIdleGate()
  resetIntroNews()
  const { close } = show({ chats: [home, space] })
  const heard: string[] = []
  const { push } = introNews<{ type: string }>(({ type }) => heard.push(type))
  push({ type: 'snapshot' })
  push({ type: 'chat.status' })
  expect(heard).toEqual(['snapshot'])
  press(' ')
  expect(heard).toEqual(['snapshot', 'chat.status'])
  expect(close).not.toHaveBeenCalled()
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})
