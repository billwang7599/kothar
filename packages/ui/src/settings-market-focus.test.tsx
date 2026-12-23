// @vitest-environment jsdom
// Settings → Skills → Add skills… swaps Settings for the Marketplace. The Marketplace's search takes the keyboard (Settings
// closing doesn't take it back to the sidebar's Settings button), and Esc goes back to the same Settings page, with focus
// on Add skills… again. The two dialogs are wired here as main.tsx wires them (openMarketplace, closeMarketplace).
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionInfo } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { MarketplaceDialog } from './marketplace.tsx'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { startAppearance } from './themes.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('max-width'), addEventListener: () => {} }))
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  startAppearance()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const skills: ExtensionInfo = {
  id: 'skills',
  name: 'Skills',
  description: 'Saved instructions',
  enabled: true,
  settings: [],
  values: {},
  settingsView: { view: { type: 'text', text: 'Your skills' } },
  market: { kind: 'skill', items: [] },
}

let openSettings = () => {}

// The sidebar's Settings button, Settings and the Marketplace, handing over as main.tsx does.
function App() {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [back, setBack] = useState(false)
  const [marketplace, setMarketplace] = useState(false)
  const [fromSettings, setFromSettings] = useState(false)
  openSettings = () => {
    setBack(false)
    setSettingsOpen(true)
  }
  return (
    <>
      <button type="button" data-sidebar-settings onClick={openSettings}>
        Settings
      </button>
      <SettingsDialog
        open={settingsOpen}
        back={back}
        page={'extension:skills' as SettingsPage}
        openPage={() => {}}
        close={() => setSettingsOpen(false)}
        engines={[]}
        accounts={[]}
        extensions={[skills]}
        modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
        workFolder={{ defaultPath: '/garage/work', canSandbox: true }}
        chooseWorkFolder={() => {}}
        connected
        send={() => {}}
        openMarketplace={() => {
          setFromSettings(settingsOpen)
          setSettingsOpen(false)
          setBack(false)
          setMarketplace(true)
        }}
      />
      <MarketplaceDialog
        open={marketplace}
        close={() => {
          setMarketplace(false)
          if (fromSettings) {
            setBack(true)
            setSettingsOpen(true)
          }
          setFromSettings(false)
        }}
        market={{ marketFailures: {}, themes: [], installed: [] }}
        connected
        send={() => {}}
      />
    </>
  )
}

function render() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <App />
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

// A closing dialog hands focus back on the next tick (Radix's focus scope): wait for that queued work.
const tick = () => act(() => new Promise<void>((done) => setTimeout(done)))
const popup = (id: string) => document.querySelector<HTMLElement>(`[data-popup="${id}"]`)
const marketSearch = () => popup('marketplace')?.querySelector<HTMLInputElement>('input[type="search"]') ?? null
const addSkills = () => popup('settings')?.querySelector<HTMLButtonElement>('[data-open-market-tab]') ?? null
const escape = () =>
  act(() => {
    ;(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })

// Settings opened from the sidebar's button, as the user does: that button is what Settings hands focus back to.
async function openSkillsPage() {
  render()
  const sidebar = document.querySelector<HTMLButtonElement>('[data-sidebar-settings]')!
  sidebar.focus()
  act(() => sidebar.click())
  await vi.waitFor(() => expect(addSkills()).not.toBeNull())
}

test('Add skills… from Settings: the Marketplace search takes the keyboard and keeps it once Settings has gone', async () => {
  await openSkillsPage()
  addSkills()!.focus()
  act(() => addSkills()!.click())
  await vi.waitFor(() => expect(popup('settings')).toBeNull())
  // Settings is gone and its focus hand-back has run: typing still goes to the Marketplace's search.
  await tick()
  expect(document.activeElement).toBe(marketSearch())
})

test('Esc in a Marketplace opened from Settings goes back to the same Settings page, with Add skills… focused', async () => {
  await openSkillsPage()
  addSkills()!.focus()
  act(() => addSkills()!.click())
  await vi.waitFor(() => expect(popup('settings')).toBeNull())
  await tick()
  escape()
  await vi.waitFor(() => expect(popup('marketplace')).toBeNull())
  await tick()
  expect(popup('settings')).not.toBeNull()
  expect(document.activeElement).toBe(addSkills())
})

test('its close button does the same', async () => {
  await openSkillsPage()
  act(() => addSkills()!.click())
  await vi.waitFor(() => expect(marketSearch()).not.toBeNull())
  act(() => popup('marketplace')!.querySelector<HTMLButtonElement>('button[aria-label^="Close"]')!.click())
  await vi.waitFor(() => expect(popup('marketplace')).toBeNull())
  await tick()
  expect(popup('settings')).not.toBeNull()
  expect(document.activeElement).toBe(addSkills())
})

test('Settings closed on its own still hands focus back to the button that opened it', async () => {
  await openSkillsPage()
  escape()
  await vi.waitFor(() => expect(popup('settings')).toBeNull())
  await tick()
  expect(document.activeElement).toBe(document.querySelector('[data-sidebar-settings]'))
})
