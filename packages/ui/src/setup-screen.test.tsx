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
import { homePicked } from './get-started.tsx'
import mainSource from './main.tsx?raw'
import { SetupScreen, type SetupStep } from './setup-screen.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  localStorage.clear()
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
  const draw = (engines: EngineInfo[]) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <MotionConfig transition={{ duration: 0 }}>
            <Tooltip.Provider>
              <SetupScreen open start={start} engines={engines} accounts={[]} chats={chats} extensions={extensions} connected send={(m) => sent.push(m)} {...actions} />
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
const button = (text: string) => [...screen().querySelectorAll('button')].find((b) => b.textContent?.startsWith(text))
const click = (b: HTMLElement | undefined) => act(() => b!.click())
const settle = (ms = 50) => act(() => new Promise((resolve) => setTimeout(resolve, ms)))

test('opens on the intro, then shows Pick your AI once its bar has filled and the engines are known', async () => {
  const { draw } = show({ engines: [] })
  expect(title()).toBe('Kothar')
  // The bar takes its own 1.6 s; with no engines known yet, the intro stays after it.
  await settle(1900)
  expect(title()).toBe('Kothar')
  draw([readyEngine])
  await settle()
  expect(title()).toBe('Pick your AI')
})

test('Pick your AI: Skip for now while none is ready, Continue once one is', async () => {
  const { draw } = show({ start: 'ai', engines: [missingEngine] })
  expect(button('Skip for now')).toBeTruthy()
  expect(screen().textContent).toContain('npm i -g alpha')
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

test('main shows it only to a new install, hides it while Settings is open, and keeps Get started from opening over it', () => {
  expect(mainSource).toContain('open={setupScreen && !firstRun && !settingsOpen}')
  expect(mainSource).toContain('!getStartedDismissed() && !setupScreen &&')
  expect(mainSource).toMatch(/if \(firstRun && state\.connected && triedDefaultAfter === undefined\) \{[^}]*setSetupScreen\(true\)/)
})
