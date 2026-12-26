// @vitest-environment jsdom
// An installed extension's new version, told at the top of its own sidebar tab with Update and Not now, from the last
// check on disk, in step with its Settings page.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ExtensionInfo, InstalledItem, MarketEntry } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { MarketContext } from './market-context.ts'
import { dropLookUps } from './market-lookup.ts'
import type { Market } from './market-rows.ts'
import { installAnswered } from './market-sent.ts'
import { mutedUpdates } from './market-updates.tsx'
import { RightSidebar } from './right-sidebar.tsx'
import { panelKey, type ChatView, type State } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const space = { id: 's1', name: 'Kothar', folders: [], files: [], engine: 'fake', archived: false, createdAt: '', status: 'idle', items: [], draft: '', queue: [] } as unknown as ChatView
const git = (change: Partial<ExtensionInfo> = {}, community: object = {}): ExtensionInfo => ({
  id: 'git',
  name: 'Git',
  description: '',
  enabled: true,
  settings: [],
  values: {},
  community: { version: '1.0.0', author: 'Someone', uses: ['panels'], source: 'marketplace', repo: 'someone/git', approved: { version: '1.0.0', uses: ['panels'] }, ...community },
  ...change,
})
const installed = (version = '1.0.0', change: Partial<InstalledItem> = {}): InstalledItem => ({ kind: 'extension', id: 'git', name: 'Git', version, source: 'marketplace', repo: 'someone/git', tag: `v${version}`, updatedAt: version, ...change })
const entry = (version: string): MarketEntry => ({ id: 'git', kind: 'extension', name: 'Git', author: 'Someone', description: '', repo: 'someone/git', latest: { tag: `v${version}`, version, uses: ['panels'], main: `code ${version}` } })

let root: Root
let host: HTMLElement
let sent: ClientMessage[]
beforeEach(() => {
  localStorage.clear()
  mutedUpdates.reload()
  dropLookUps()
  sent = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

const send = (m: ClientMessage) => void sent.push(m)
const listing = (version = '1.1.0'): Market => ({ catalog: { entries: [entry(version)], saved: true }, installed: [installed()], marketFailures: {}, extensions: [git()], communityExtensions: true })
async function show(market: Market | undefined, extension = git()) {
  await act(async () =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <MarketContext value={market}>
              <RightSidebar
                chatId="s1"
                chats={[space]}
                workFolder={{ defaultPath: '/w', canSandbox: true } as State['workFolder']}
                readOnly={false}
                connected
                send={send}
                extensionUi={{ chatId: 's1', panels: [{ extension: 'git', id: 'changes', title: 'Changes' }], commands: [] } as unknown as State['extensionUi']}
                extensions={[extension]}
                panelViews={{ [panelKey('s1', 'git', 'changes')]: { view: { type: 'text', text: 'Two files changed' } } } as unknown as State['panelViews']}
              />
              <ConfirmDialog />
            </MarketContext>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
const notice = () => host.querySelector<HTMLElement>('[data-tab-update]')
const labels = () => [...(notice()?.querySelectorAll('button') ?? [])].map((b) => b.textContent)
const click = (label: string, within: Element = notice()!) => act(async () => [...within.querySelectorAll('button')].find((b) => b.textContent === label)!.click())
const dialog = () => document.querySelector('[role="alertdialog"]')!
const asked = () => sent.filter((m) => m.type.startsWith('market'))
/** The notice's code and the tab's own view, both loaded late, are in. */
const ready = () =>
  vi.waitFor(() => {
    expect(notice()).not.toBeNull()
    expect(host.querySelector('[role="tabpanel"]')!.textContent).toContain('Two files changed')
  }, { timeout: 10_000 })

test('a new version is one line over the tab, and Update asks the same question as Settings, then says it is under way', async () => {
  await show(listing())
  await ready()
  expect(notice()!.querySelector('[data-notice-words]')!.textContent).toBe('1.1.0 is available')
  expect(labels()).toEqual(['Update', 'Not now'])
  expect(host.querySelector('[role="tabpanel"]')!.textContent).toContain('Two files changed')
  await click('Update')
  expect(dialog().textContent).toContain('Update Git to 1.1.0?1.0.0 → 1.1.0')
  expect(asked()).toEqual([])
  await click('Update', dialog())
  expect(asked()).toEqual([{ type: 'market.install', kind: 'extension', id: 'git', confirmed: { tag: 'v1.1.0', version: '1.1.0', main: 'code 1.1.0', added: [] } }])
  expect(notice()!.textContent).toBe('Updating to 1.1.0…')
  const error = "Couldn't reach main.mjs in someone/git: it took too long"
  act(() => installAnswered({ type: 'market.installFailed', kind: 'extension', id: 'git', error }))
  await show({ ...listing(), marketFailures: { 'extension:git': { count: 1, error } } })
  expect(notice()!.textContent).toContain('The Marketplace took too long.')
  expect(labels()).toEqual(['Try again', 'Not now'])
  await show({ ...listing(), installed: [installed('1.1.0')] })
  expect(notice()).toBeNull()
})

test('Not now quiets that version here and in Settings; the next one is offered again', async () => {
  await show(listing())
  await ready()
  await click('Not now')
  expect(notice()).toBeNull()
  expect(mutedUpdates.get()).toEqual({ 'extension:git': '1.1.0' })
  await show(listing('1.2.0'))
  expect(notice()!.textContent).toContain('1.2.0')
  // Said in Settings, it goes from the tab too, at once.
  act(() => mutedUpdates.write({ 'extension:git': '1.2.0' }))
  expect(notice()).toBeNull()
})

test('it reads the last check from disk once, and never asks for a new one', async () => {
  const unknown = { ...listing(), catalog: undefined }
  await show(unknown)
  await vi.waitFor(() => expect(asked()).toEqual([{ type: 'marketplace.list', saved: true }]), { timeout: 10_000 })
  await show({ ...unknown })
  expect(asked()).toHaveLength(1)
  await show(listing())
  expect(notice()).not.toBeNull()
  expect(asked()).toHaveLength(1)
})

test('nothing for an extension from a folder, or while the Marketplace is off', async () => {
  await show(listing())
  await ready()
  await show({ ...listing(), installed: [installed('1.0.0', { source: 'local' })] }, git({}, { source: 'local' }))
  expect(notice()).toBeNull()
  await show(undefined)
  expect(notice()).toBeNull()
  expect(asked()).toEqual([])
})

test('its one-off update comes first, so only one notice shows (styles.css hides the ones after)', async () => {
  await show(listing(), git({ upgrade: { status: 'available', version: 1, title: 'Sort notes' } }))
  await ready()
  const banners = notice()!.closest('[data-top-banners]')!
  expect([...banners.children].map((b) => ('tabUpdate' in (b as HTMLElement).dataset ? 'version' : 'one-off'))).toEqual(['one-off', 'version'])
})

test('a listing it cannot draw leaves the tab working, and the next one draws', async () => {
  await show(listing())
  await ready()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await show({ ...listing(), catalog: { entries: [null as unknown as MarketEntry] } })
  expect(notice()).toBeNull()
  expect(host.querySelector('[role="tabpanel"]')!.textContent).toContain('Two files changed')
  await show(listing())
  expect(notice()).not.toBeNull()
})
