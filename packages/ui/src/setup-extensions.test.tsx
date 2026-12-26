// @vitest-environment jsdom
// Setup's Pick your AI has the Community extensions switch (off by default); only once it's on do a few suggestions
// open under it. It's the same setting as Settings → General → Extensions, and what's done here keeps Home from asking again.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig, MotionGlobalConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SUGGESTED_EXTENSIONS, type ChatInfo, type ClientMessage, type EngineInfo } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import mainSource from './main.tsx?raw'
import { catalogAnswered } from './market-lookup.ts'
import { CommunitySection } from './settings/marketplace-page.tsx'
import type { PageProps } from './settings/types.ts'
import { extensionsSetUp } from './setup-parts.tsx'
import { SetupScreen } from './setup-screen.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
// jsdom never ends an exit on its own: skipped, a fold that closes is gone once it's done.
MotionGlobalConfig.skipAnimations = true

let root: Root
let host: HTMLElement
const sent: ClientMessage[] = []

beforeEach(() => {
  sent.length = 0
  localStorage.clear()
  sessionStorage.clear()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

const engine = { id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true } as EngineInfo
const home = { id: 'main', name: 'Home', folders: [], files: [], engine: 'fake', archived: false, extension: 'home' } as unknown as ChatInfo

/** Setup on Pick your AI and Settings → General → Extensions side by side, sharing the one setting the core keeps. */
function Both({ offline = false, settings = true }: { offline?: boolean; settings?: boolean }) {
  const [on, setOn] = useState(false)
  const send = (m: ClientMessage) => {
    sent.push(m)
    if (m.type === 'communityExtensions.setEnabled') setOn(m.enabled)
  }
  const page = { extensions: [], workFolder: {}, connected: true, send, communityExtensions: on } as unknown as PageProps
  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
        <Tooltip.Provider>
          <SetupScreen
            open
            start="ai"
            engines={[engine]}
            accounts={[]}
            chats={[home]}
            setup={undefined}
            connected
            send={send}
            close={() => {}}
            openSettings={() => {}}
            extensions={{ extensions: [], communityExtensions: on, marketFailures: {}, offline }}
          />
          {settings && (
            <div data-settings>
              <CommunitySection {...page} />
            </div>
          )}
          <ConfirmDialog />
        </Tooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  )
}

const render = (props: Parameters<typeof Both>[0] = {}) => act(() => root.render(<Both {...props} />))
const setup = () => document.querySelector<HTMLElement>('[data-setup-screen]')!
const masterIn = (where: HTMLElement) => where.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Community extensions"]')!
const settingsPage = () => document.querySelector<HTMLElement>('[data-settings]')!
const suggestions = () => [...setup().querySelectorAll('[data-suggested]')].map((row) => row.getAttribute('data-suggested'))
const answer = async (ok: boolean) => {
  const [cancel, confirming] = [...document.querySelector('[role="alertdialog"]')!.querySelectorAll('button')]
  await act(async () => (ok ? confirming : cancel)!.click())
}
const flip = (button: HTMLButtonElement) => act(async () => button.click())
// What the Marketplace answers when a suggestion's asks are looked up, before its question.
const listed = () => {
  const latest = { tag: 'v1', version: '1.0.0', uses: ['panels' as const] }
  const entries = SUGGESTED_EXTENSIONS.map(({ id, name, repo }) => ({ id, name, repo, kind: 'extension' as const, author: 'Kothar', description: '', latest }))
  return act(async () => catalogAnswered({ type: 'marketplace.catalog', entries }))
}
const notes = () => sent.flatMap((m) => (m.type === 'setup.note' ? [m.what] : []))
// Anything from the Marketplace: its catalog, an install. Showing setup must send none of it.
const marketSent = () => sent.filter((m) => m.type.startsWith('market.'))

test('Pick your AI has the Community extensions switch, off, with no suggestions and nothing from the Marketplace', () => {
  render({ settings: false })
  expect(setup().querySelector('[data-suggested-extensions]')).not.toBeNull()
  expect(masterIn(setup()).getAttribute('aria-checked')).toBe('false')
  expect(suggestions()).toEqual([])
  expect(setup().querySelector('[data-suggested-more]')).toBeNull()
  expect(marketSent()).toEqual([])
})

test('turned on (after the same confirm as Settings), the suggestions open under it; turned off, they fold away', async () => {
  render({ settings: false })
  await flip(masterIn(setup()))
  // Cancelled: nothing changes, nothing is remembered.
  await answer(false)
  expect(suggestions()).toEqual([])
  expect(notes()).toEqual([])

  await flip(masterIn(setup()))
  await answer(true)
  expect(sent).toContainEqual({ type: 'communityExtensions.setEnabled', enabled: true })
  expect(suggestions()).toEqual(SUGGESTED_EXTENSIONS.map((s) => s.id))
  // Still nothing installed or read: only a suggestion's own switch does that.
  expect(marketSent()).toEqual([])

  await flip(masterIn(setup()))
  expect(sent.filter((m) => m.type === 'communityExtensions.setEnabled').at(-1)).toEqual({ type: 'communityExtensions.setEnabled', enabled: false })
  expect(suggestions()).toEqual([])
})

test('a suggestion installs only on its own switch, after asking', async () => {
  render({ settings: false })
  await flip(masterIn(setup()))
  await answer(true)
  const first = SUGGESTED_EXTENSIONS[0]!
  await flip(setup().querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${first.name}"]`)!)
  await listed()
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(`Turn on ${first.name}?`)
  expect(marketSent()).toEqual([])
  await answer(true)
  expect(marketSent()).toEqual([{ type: 'market.installSuggested', id: first.id, asks: { uses: ['panels'] } }])
})

test('it is the same setting as Settings → General → Extensions: either switch moves both', async () => {
  render()
  await flip(masterIn(settingsPage()))
  await answer(true)
  expect(masterIn(setup()).getAttribute('aria-checked')).toBe('true')
  expect(suggestions()).toEqual(SUGGESTED_EXTENSIONS.map((s) => s.id))

  await flip(masterIn(setup()))
  expect(masterIn(settingsPage()).getAttribute('aria-checked')).toBe('false')
  expect(suggestions()).toEqual([])
})

test('offline, the list says so calmly and setup can still go on', async () => {
  render({ offline: true, settings: false })
  await flip(masterIn(setup()))
  await answer(true)
  expect(setup().querySelector('[data-suggested-more]')?.textContent).toBe('You’re offline. Turn these on once you’re back.')
  for (const s of SUGGESTED_EXTENSIONS) {
    expect(setup().querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${s.name}"]`)!.disabled).toBe(true)
  }
  const go = [...setup().querySelectorAll('button')].find((b) => b.textContent === 'Continue')
  expect(go?.disabled).toBe(false)
})

test('turning them on or installing one in setup tells the core, which keeps it in the main folder for Home', async () => {
  render({ settings: false })
  await flip(masterIn(setup()))
  await answer(true)
  expect(notes()).toEqual(['on'])
  // Left off again: the core forgets 'on' unless one was installed (core.test.ts).
  await flip(masterIn(setup()))
  expect(notes()).toEqual(['on', 'off'])
  await flip(masterIn(setup()))
  await answer(true)
  await flip(setup().querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${SUGGESTED_EXTENSIONS[0]!.name}"]`)!)
  await listed()
  await answer(true)
  expect(notes()).toEqual(['on', 'off', 'on', 'installed'])
  // Nothing of it is kept in the window's own storage.
  expect(Object.keys(localStorage).filter((k) => k.startsWith('kothar.setup'))).toEqual([])

  // Home's suggestions are given only while the main folder's setup says nothing of them.
  expect(extensionsSetUp(undefined)).toBe(false)
  expect(extensionsSetUp({ done: true })).toBe(false)
  expect(extensionsSetUp({ extensions: 'on' })).toBe(true)
  expect(extensionsSetUp({ extensions: 'installed' })).toBe(true)
  expect(mainSource).toMatch(/market=\{marketplaceOn && !extensionsSetUp\(state\.workFolder\.setup\) \? homeMarket : undefined\}/)
})
