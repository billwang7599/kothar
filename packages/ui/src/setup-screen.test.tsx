// @vitest-environment jsdom
// The setup screen a brand-new install opens to: intro, Pick your AI, Pick your tools, Where to start, all skippable.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatInfo, ClientMessage, EngineInfo, ExtensionInfo } from '@kothar/core/shared'
import { HOME_STARTERS } from './chat/starters.tsx'
import { draftOf } from './drafts.ts'
import { homePicked, pickHome as pickHomeForTest } from './get-started.tsx'
import mainSource from './main.tsx?raw'
import { FORM_MS } from './intro-field.ts'
import { INTRO_TIMES, introPlayed, SetupScreen, WELCOME, type SetupStep } from './setup-screen.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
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
const extension = (id: string, change: Partial<ExtensionInfo> = {}) =>
  ({ id, name: id[0]!.toUpperCase() + id.slice(1), description: `What ${id} does.`, enabled: true, settings: [], values: {}, ...change }) as ExtensionInfo
const extensions = [
  extension('notes'),
  extension('git'),
  extension('processes', { enabled: false }),
  extension('home', { alwaysOn: true }),
  extension('theirs', { community: {} as ExtensionInfo['community'] }),
]
const home = { id: 'main', name: 'Home', folders: [], files: [], engine: 'fake', archived: false, extension: 'home' } as unknown as ChatInfo

function show({ start, engines = [readyEngine], chats = [home] }: { start?: SetupStep; engines?: EngineInfo[]; chats?: ChatInfo[] } = {}) {
  const sent: ClientMessage[] = []
  const actions = { close: vi.fn(), openSettings: vi.fn(), newSpace: vi.fn(), openChat: vi.fn(), importProjects: vi.fn() }
  const draw = (engines: EngineInfo[], open = true) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <MotionConfig transition={{ duration: 0 }}>
            <Tooltip.Provider>
              <SetupScreen open={open} start={start} engines={engines} accounts={[]} chats={chats} extensions={extensions} connected send={(m) => sent.push(m)} {...actions} />
            </Tooltip.Provider>
          </MotionConfig>
        </LazyMotion>,
      ),
    )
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
  expect(next.closest('section')?.querySelector('h2')?.textContent).toBe('Pick your tools')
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
  expect(title()).toBe('Pick your tools')
  draw([readyEngine], false)
  await vi.waitFor(() => expect(document.querySelector('[data-setup-screen]')).toBeNull(), { timeout: 3000 })
  draw([readyEngine])
  expect(intro()).toBeNull()
  expect(title()).toBe('Pick your tools')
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
  expect(title()).toBe('Pick your tools')
})

test('Pick your tools: a tile per built-in extension with a switch, pressed while on, and a tap switches it', () => {
  const { sent } = show({ start: 'tools' })
  const tiles = [...screen().querySelectorAll<HTMLButtonElement>('[aria-label="Extensions"] button')]
  expect(tiles.map((t) => t.textContent)).toEqual(['✓Notes', '✓Git', 'Processes'])
  expect(tiles.map((t) => t.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'false'])
  click(tiles[1])
  click(tiles[2])
  expect(sent).toEqual([
    { type: 'extension.setEnabled', extensionId: 'git', enabled: false },
    { type: 'extension.setEnabled', extensionId: 'processes', enabled: true },
  ])
})

test('Where to start: New space ends setup and opens New space; Just chat in Home opens Home and counts', () => {
  const first = show({ start: 'start' })
  click(button('New space'))
  expect(first.close).toHaveBeenCalledWith(true)
  expect(first.newSpace).toHaveBeenCalled()
  act(() => root.unmount())
  root = createRoot(container)
  const second = show({ start: 'start' })
  click(button('Just chat in Home'))
  expect(second.openChat).toHaveBeenCalledWith('main')
  expect(homePicked()).toBe(true)
  // Then You're set up, which hands over to Home.
  expect(second.close).not.toHaveBeenCalled()
})

test("You're set up offers starter prompts: one puts its prompt in Home's box, unsent, and ends setup", async () => {
  const { close, openChat } = show({ start: 'start' })
  click(button('Just chat in Home'))
  await settle()
  expect(title()).toBe('You’re set up')
  expect(button('Skip setup')).toBeUndefined()
  click(button('Plan my week'))
  expect(close).toHaveBeenCalledWith(true)
  expect(openChat).toHaveBeenLastCalledWith('main')
  expect(draftOf('main')).toBe(HOME_STARTERS[0]!.prompt)
})

test("You're set up: Start chatting just ends setup in Home", async () => {
  const { close } = show({ start: 'start' })
  click(button('Just chat in Home'))
  await settle()
  click(button('Start chatting'))
  expect(close).toHaveBeenCalledWith(true)
  expect(draftOf('main')).toBe('')
})

test('Where to start offers Import only when something was found, and Home only while it exists', () => {
  show({ start: 'start', chats: [] })
  expect(button('Import from your setup')).toBeUndefined()
  expect(button('Just chat in Home')).toBeUndefined()
  expect(button('New space')).toBeTruthy()
})

test('Skip setup closes it as skipped, from any step', () => {
  const { close } = show({ start: 'tools' })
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
  const { close, openChat } = show({ chats: [home, space] })
  expect(title()).toBe(WELCOME.title)
  press(' ')
  expect(prompt()?.textContent).toBe(WELCOME.prompt)
  press(' ')
  await settle()
  expect(close).toHaveBeenCalledWith(true)
  expect(openChat).not.toHaveBeenCalled()
})
