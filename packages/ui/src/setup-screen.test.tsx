// @vitest-environment jsdom
// The setup screen a brand-new install opens to: intro, Pick your AI, Get extensions, Where to start when there's
// something to import, then the app; all skippable.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatInfo, ClientMessage, DetectedSetup, EngineInfo, ExtensionInfo, MarketEntry } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { dismissGetStarted, pickHome as pickHomeForTest } from './get-started.tsx'
import type { Market } from './marketplace.tsx'
import mainSource from './main.tsx?raw'
import { FORM_MS } from './intro-field.ts'
import { receiveSuggestions, resetSuggestions } from './import-projects.tsx'
import { EXTENSIONS_STEP, FEATURED_EXTENSIONS, INTRO_TIMES, introPlayed, SetupScreen, START_STEP, WELCOME, type SetupStep } from './setup-screen.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  resetSuggestions()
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
const missingEngine = engine({ id: 'alpha', name: 'Alpha', installed: false, install: 'npm i -g alpha' })
const entry = (id: string, name: string): MarketEntry => ({
  id,
  kind: 'extension',
  name,
  author: 'kothar',
  description: `What ${name} does, at length.`,
  repo: `kothar/${id}`,
  latest: { tag: 'v1.0.0', version: '1.0.0', uses: ['panels'] },
})
// The catalog lists Git, Notes and Browser of the featured ones (Home and Artifacts left out), and one that isn't featured.
const catalog = { entries: [entry('notes', 'Notes'), entry('hello', 'Hello'), entry('git', 'Git'), entry('browser', 'Browser')] }
const noMarket: Market = { catalog: undefined, installed: [], marketFailures: {}, extensions: [], communityExtensions: false }
const community = (id: string, enabled: boolean) =>
  ({ id, name: id, description: '', enabled, settings: [], values: {}, community: { version: '1.0.0', uses: ['panels'], repo: `kothar/${id}`, running: undefined } }) as unknown as ExtensionInfo
const home = { id: 'main', name: 'Home', folders: [], files: [], engine: 'fake', archived: false, extension: 'home' } as unknown as ChatInfo

type ShowOptions = { start?: SetupStep; engines?: EngineInfo[]; chats?: ChatInfo[]; market?: Market; canImport?: boolean }

function show({ start, engines = [readyEngine], chats = [home], market = noMarket, canImport = false }: ShowOptions = {}) {
  const sent: ClientMessage[] = []
  const actions = { close: vi.fn(), openSettings: vi.fn(), ...(canImport && { importProjects: vi.fn() }) }
  let shownMarket = market
  const draw = (engines: EngineInfo[], open = true, next: Market = shownMarket) => {
    shownMarket = next
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <MotionConfig transition={{ duration: 0 }}>
            <Tooltip.Provider>
              <SetupScreen open={open} start={start} engines={engines} accounts={[]} chats={chats} market={next} connected send={(m) => sent.push(m)} {...actions} />
              <ConfirmDialog />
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
const space = { id: 's1', name: 'kothar', folders: [], files: [], engine: 'fake', archived: false } as unknown as ChatInfo

test('opens on the intro: the heading once the K has settled, the prompt a beat later, then it waits for a key', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { close } = show()
  // The welcome is the dialog's title from the start, for screen readers; it shows after the K and its light pass.
  expect(title()).toBe(WELCOME.title)
  expect(phase()).toBe('forming')
  await act(async () => vi.advanceTimersByTime(FORM_MS))
  expect(phase()).toBe('forming')
  await act(async () => vi.advanceTimersByTime(INTRO_TIMES.title - FORM_MS))
  expect(phase()).toBe('title')
  expect(prompt()?.getAttribute('aria-hidden')).toBe('true')
  await act(async () => vi.advanceTimersByTime(INTRO_TIMES.prompt - INTRO_TIMES.title))
  expect(phase()).toBe('ready')
  expect(prompt()?.textContent).toBe(WELCOME.prompt)
  expect(prompt()?.getAttribute('aria-hidden')).toBe('false')
  // No timer moves it on: it waits for a key.
  await act(async () => vi.advanceTimersByTime(60_000))
  expect(title()).toBe(WELCOME.title)
  expect(close).not.toHaveBeenCalled()
})

test('intro: shows only the mark, the welcome and its prompt, with no Skip setup or step dots', async () => {
  show()
  expect(button('Skip setup')).toBeUndefined()
  expect(screen().querySelector('[aria-label="Setup steps"]')).toBeNull()
  expect(screen().querySelectorAll('button')).toHaveLength(0)
  press(' ')
  expect(phase()).toBe('ready')
  expect(button('Skip setup')).toBeUndefined()
  // On the steps after it, Skip setup is there.
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
  expect(button('Skip setup')).toBeTruthy()
})

test('the step dots sit with the step, over its heading, not apart in the top bar', async () => {
  show({ start: 'ai' })
  const dots = screen().querySelector('[aria-label="Setup steps"]')!
  const section = dots.closest('section')!
  expect(section).not.toBeNull()
  expect(section.querySelector('h2')?.textContent).toBe('Pick your AI')
  expect(dots.nextElementSibling?.querySelector('h2')).not.toBeNull()
  expect(dots.querySelector('[aria-current="step"]')).toBe(dots.firstElementChild)
  click(button('Continue'))
  await settle()
  const next = screen().querySelector('[aria-label="Setup steps"]')!
  expect(next.closest('section')?.querySelector('h2')?.textContent).toBe('Get extensions')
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
  // On the steps, Esc still closes setup as skipped, as Skip setup does.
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

test('intro: a key once the engines are known but setup is done goes straight into the workspace', async () => {
  const { close } = show({ chats: [home, space] })
  press(' ')
  expect(close).not.toHaveBeenCalled()
  press('Enter')
  await settle()
  expect(close).toHaveBeenCalledWith(true)
  expect(button('Skip setup')).toBeUndefined()
})

test('intro: Just chat in Home picked before counts as set up too', async () => {
  pickHomeForTest()
  const { close } = show()
  press(' ')
  press(' ')
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})

test('intro: with no agent ready, the key goes to setup even if a space exists', async () => {
  const { close } = show({ engines: [missingEngine], chats: [home, space] })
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
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { close } = show()
  await act(async () => vi.advanceTimersByTime(INTRO_TIMES.reduced.prompt))
  expect(phase()).toBe('ready')
  await act(async () => vi.advanceTimersByTime(60_000))
  expect(close).not.toHaveBeenCalled()
  vi.useRealTimers()
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
})

test('Settings opened from setup and closed again: back on the same step, with no intro and no fade in', async () => {
  // A space exists but no agent is ready, so the intro goes on to Pick your AI.
  const { draw, openSettings, close } = show({ engines: [missingEngine], chats: [home, space] })
  press(' ')
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
  click(button('Add another agent'))
  expect(openSettings).toHaveBeenCalledWith('engines', 'add-acp-agent')
  // main closes the screen while Settings shows, then opens it again. Signed in meanwhile, it still doesn't leave.
  draw([missingEngine], false)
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
  expect(title()).toBe('Get extensions')
  draw([readyEngine], false)
  await vi.waitFor(() => expect(document.querySelector('[data-setup-screen]')).toBeNull(), { timeout: 3000 })
  draw([readyEngine])
  expect(intro()).toBeNull()
  expect(title()).toBe('Get extensions')
})

test('Pick your AI: Skip for now while none is ready, Continue once one is', async () => {
  const { draw } = show({ start: 'ai', engines: [missingEngine] })
  expect(button('Skip for now')).toBeTruthy()
  expect(screen().textContent).toContain('npm i -g alpha')
  // The whole command shows, never cut off: it wraps between its words, each word in one piece; Copy copies it all.
  const command = screen().querySelector('[data-install-command] code')!
  expect(command.textContent).toBe('npm i -g alpha')
  expect(command.className).not.toMatch(/truncate/)
  expect([...command.querySelectorAll('.inline-block')].map((w) => w.textContent)).toEqual(['npm', 'i', '-g', 'alpha'])
  draw([missingEngine, readyEngine])
  click(button('Continue'))
  await settle()
  expect(title()).toBe('Get extensions')
})






test('Skip setup closes it as skipped, from any step', () => {
  const { close } = show({ start: 'extensions' })
  click(button('Skip setup'))
  expect(close).toHaveBeenCalledWith(false)
})

test('main opens it on the intro each time the app opens, from the first frame, and keeps Get started from opening over it', () => {
  expect(mainSource).toContain('const [introDue] = useState(() => !introPlayed())')
  expect(mainSource).toContain('const [setupScreen, setSetupScreen] = useState(introDue)')
  expect(mainSource).toContain('open={setupScreen && !(firstRun && defaultRefused) && !settingsOpen}')
  expect(mainSource).toContain('instant={!state.loaded}')
  expect(mainSource).toContain('!getStartedDismissed() && !setupScreen && !introDue &&')
})

test('the intro counts as played for this window once it shows, so a reload in the same window skips it', () => {
  sessionStorage.clear()
  expect(introPlayed()).toBe(false)
  show()
  expect(introPlayed()).toBe(true)
  act(() => root.unmount())
  root = createRoot(container)
  // A screen opened past the intro (Get started's steps, say) doesn't count it.
  sessionStorage.clear()
  show({ start: 'ai' })
  expect(introPlayed()).toBe(false)
})

test('a restart once set up: the intro, then a key straight into the workspace', async () => {
  sessionStorage.clear()
  pickHomeForTest()
  const { close } = show({ chats: [home, space] })
  expect(title()).toBe(WELCOME.title)
  press(' ')
  expect(prompt()?.textContent).toBe(WELCOME.prompt)
  press(' ')
  await settle()
  expect(close).toHaveBeenCalledWith(true)
})

test('a restart after going through setup, with no space made: straight into the workspace while an engine is ready', async () => {
  dismissGetStarted()
  const { close } = show({ chats: [] })
  press(' ')
  press(' ')
  await settle()
  expect(close).toHaveBeenCalledWith(true)
  act(() => root.unmount())
  root = createRoot(container)
  // With no engine ready, setup again.
  const again = show({ chats: [], engines: [missingEngine] })
  press(' ')
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
  expect(again.close).not.toHaveBeenCalled()
})

const listAsks = (sent: ClientMessage[]) => sent.filter((m) => m.type === 'marketplace.list').length
const featured = () => [...screen().querySelectorAll<HTMLElement>('[data-featured]')]
const confirmButton = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((b) => b.textContent === text)

test('setup is two steps: Pick your AI, then Get extensions, whose Continue lands in the app', async () => {
  const { close } = show({ start: 'ai' })
  expect([...screen().querySelectorAll('[aria-label="Setup steps"] li')]).toHaveLength(2)
  click(button('Continue'))
  await settle()
  expect(title()).toBe('Get extensions')
  const dots = screen().querySelector('[aria-label="Setup steps"]')!
  expect(dots.querySelector('[aria-current="step"]')).toBe(dots.children[1])
  expect(button('Skip setup')).toBeTruthy()
  click(button('Skip for now'))
  expect(close).toHaveBeenCalledWith(true)
})

test('Get extensions asks the Marketplace only once it shows, never on the intro or the step before', async () => {
  const { sent } = show()
  press(' ')
  press(' ')
  await settle()
  expect(title()).toBe('Pick your AI')
  expect(listAsks(sent)).toBe(0)
  click(button('Continue'))
  await settle()
  expect(listAsks(sent)).toBe(1)
  expect(screen().textContent).toContain(EXTENSIONS_STEP.loading)
})

test('Get extensions lists the featured ones the catalog has, in their order, each with its own line', () => {
  show({ start: 'extensions', market: { ...noMarket, catalog } })
  expect(featured().map((row) => row.dataset.featured)).toEqual(['git', 'notes', 'browser'])
  const git = featured()[0]!
  expect(git.textContent).toContain(FEATURED_EXTENSIONS.find((f) => f.id === 'git')!.line)
  expect(git.textContent).not.toContain('at length')
})

test('Install asks first, shows Installing… until it lands, then Turn on…, then On; Continue once one is in', async () => {
  const { sent, draw } = show({ start: 'extensions', market: { ...noMarket, catalog } })
  expect(button('Skip for now')).toBeTruthy()
  const install = () => [...featured()[0]!.querySelectorAll('button')].find((b) => b.textContent === 'Install')
  click(install())
  await settle()
  expect(sent.filter((m) => m.type === 'market.install')).toEqual([])
  // The confirm shows over the setup screen, not under it.
  const layer = (el: Element) => Number(/\bz-(\d+)\b/.exec(el.className)?.[1])
  expect(layer(document.querySelector('[role="alertdialog"]')!)).toBeGreaterThan(layer(screen()))
  await act(async () => confirmButton('Install')!.click())
  await settle()
  expect(sent.filter((m) => m.type === 'market.install')).toEqual([{ type: 'market.install', kind: 'extension', id: 'git' }])
  expect(featured()[0]!.textContent).toContain('Installing…')
  const installed = [{ kind: 'extension' as const, id: 'git', name: 'Git', version: '1.0.0', source: 'marketplace' as const }]
  draw([readyEngine], true, { ...noMarket, catalog, installed, extensions: [community('git', false)] })
  expect(featured()[0]!.textContent).toContain('Turn on…')
  expect(button('Continue')).toBeTruthy()
  draw([readyEngine], true, { ...noMarket, catalog, installed, extensions: [community('git', true)], communityExtensions: true })
  expect(featured()[0]!.textContent).toContain('On')
  expect(featured()[0]!.textContent).toContain('Starts when Kothar restarts.')
})

test('Install that fails says so in plain words and can be pressed again', async () => {
  const { draw } = show({ start: 'extensions', market: { ...noMarket, catalog } })
  click([...featured()[1]!.querySelectorAll('button')].find((b) => b.textContent === 'Install'))
  await act(async () => confirmButton('Install')!.click())
  await settle()
  draw([readyEngine], true, { ...noMarket, catalog, marketFailures: { 'extension:notes': { error: 'HTTP 500', count: 1 } } })
  expect(featured()[1]!.textContent).toContain('Couldn’t install it.')
  expect(featured()[1]!.textContent).not.toContain('HTTP 500')
  expect([...featured()[1]!.querySelectorAll('button')].find((b) => b.textContent === 'Install')?.disabled).toBe(false)
})

test('Get extensions offline: one calm line, no ask, and Skip for now still goes on', () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const { sent, close } = show({ start: 'extensions' })
  expect(screen().querySelector('[data-extensions-problem]')?.textContent).toBe(EXTENSIONS_STEP.offline)
  expect(listAsks(sent)).toBe(0)
  click(button('Skip for now'))
  expect(close).toHaveBeenCalledWith(true)
})

test("Get extensions when the catalog can't load: says so, asks again only on Try again, and Continue still works", () => {
  const { sent, draw, close } = show({ start: 'extensions' })
  expect(listAsks(sent)).toBe(1)
  draw([readyEngine], true, { ...noMarket, catalog: { error: "Couldn't reach github.com: boom" } })
  expect(screen().querySelector('[data-extensions-problem]')?.textContent).toContain(EXTENSIONS_STEP.failed)
  expect(listAsks(sent)).toBe(1)
  click(button('Try again'))
  expect(listAsks(sent)).toBe(2)
  click(button('Skip for now'))
  expect(close).toHaveBeenCalledWith(true)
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

test('Where to start: shown after Get extensions when the scan found something, with three step dots', async () => {
  const { sent, close, importProjects } = show({ start: 'ai', canImport: true })
  // Asked once Pick your AI shows, on this Mac, so it's known by the end.
  expect(suggestAsks(sent)).toBe(1)
  answer(['kothar', 'site'], foundSetup)
  expect([...screen().querySelectorAll('[aria-label="Setup steps"] li')]).toHaveLength(3)
  click(button('Continue'))
  await settle()
  expect(title()).toBe('Get extensions')
  click(button('Skip for now'))
  await settle()
  expect(close).not.toHaveBeenCalled()
  expect(title()).toBe(START_STEP.title)
  const dots = screen().querySelector('[aria-label="Setup steps"]')!
  expect(dots.children).toHaveLength(3)
  expect(dots.querySelector('[aria-current="step"]')).toBe(dots.children[2])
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

test('Where to start: skipped when the scan found nothing; Get extensions goes straight into the app, with two dots', async () => {
  const { sent, close } = show({ start: 'ai', canImport: true })
  answer([], emptySetup)
  expect([...screen().querySelectorAll('[aria-label="Setup steps"] li')]).toHaveLength(2)
  click(button('Continue'))
  await settle()
  // Answered already: Get extensions doesn't ask again.
  expect(suggestAsks(sent)).toBe(1)
  click(button('Skip for now'))
  expect(close).toHaveBeenCalledWith(true)
  expect(screen().textContent).not.toContain(START_STEP.title)
})

test('Where to start: waits for a late answer, then gives way to the app if it found nothing', async () => {
  const { close } = show({ start: 'extensions', canImport: true })
  click(button('Skip for now'))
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
  for (const go of ['Continue', 'Skip for now', '']) {
    seen.push(screen().textContent ?? '')
    if (go) click(button(go))
    await settle()
  }
  expect(seen.join(' ')).not.toMatch(/Memory|Pick your tools/)
})
