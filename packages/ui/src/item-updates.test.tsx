// @vitest-environment jsdom
// Settings → Marketplace → Updates: what's installed that has a newer version, Update and Update all, and every state in
// between, each from what the core says, with nothing asked of the network until Check now.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, CoreMessage, ExtensionInfo, InstalledItem, MarketEntry, RestartState } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { MarketplaceDialog, shownRows } from './marketplace.tsx'
import { dropLookUps } from './market-lookup.ts'
import { installAnswered } from './market-sent.ts'
import { updatesOf } from './market-rows.ts'
import { mutedUpdates } from './market-updates.tsx'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { CHECKS_ONLY } from './settings/item-updates.tsx'
import { initialState, reduce, type State } from './state.ts'
import { startAppearance } from './themes.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const NOW = Date.parse('2026-12-25T12:00:00Z')
const HOUR = 60 * 60_000
let root: Root
let container: HTMLElement
let online = true

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('max-width'), addEventListener: () => {} }))
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
  online = true
  localStorage.clear()
  mutedUpdates.reload()
  dropLookUps()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  startAppearance()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const item = (id: string, change: Partial<InstalledItem> = {}): InstalledItem => ({
  kind: 'extension',
  id,
  name: id,
  version: '1.0.0',
  source: 'marketplace',
  repo: `someone/${id}`,
  tag: 'v1.0.0',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...change,
})
const info = (id: string, change: Partial<ExtensionInfo> = {}, community: Partial<NonNullable<ExtensionInfo['community']>> = {}): ExtensionInfo => ({
  id,
  name: id,
  description: '',
  enabled: true,
  settings: [],
  values: {},
  community: { version: '1.0.0', author: 'Someone', uses: ['panels'], source: 'marketplace', repo: `someone/${id}`, approved: { version: '1.0.0', uses: ['panels'] }, ...community },
  ...change,
})
const entry = (id: string, version = '1.1.0', latest: Partial<NonNullable<MarketEntry['latest']>> = {}, change: Partial<MarketEntry> = {}): MarketEntry => ({
  id,
  kind: 'extension',
  name: id,
  author: 'Someone',
  description: '',
  repo: `someone/${id}`,
  latest: { tag: `v${version}`, version, uses: ['panels'], main: `code of ${id} ${version}`, ...latest },
  ...change,
})
const theme = (id: string, version: string): [InstalledItem, MarketEntry] => [
  item(id, { kind: 'theme' }),
  { ...entry(id, version), kind: 'theme', latest: { tag: `v${version}`, version } },
]
const [nord, nordEntry] = theme('Nord', '2.0.0')

type Extra = { connected?: boolean; restart?: RestartState; page?: SettingsPage }
let state: State
let sent: ClientMessage[]
let extra: Extra
function draw() {
  const { catalog, themes, installed, marketFailures, extensions, communityExtensions, marketplace } = state
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsDialog
              open
              page={extra.page ?? 'marketplace'}
              openPage={() => {}}
              close={() => {}}
              engines={[]}
              accounts={[]}
              extensions={extensions}
              modelLists={{ chat: [], workers: [] }}
              workFolder={{ defaultPath: '/garage/work', canSandbox: true }}
              chooseWorkFolder={() => {}}
              openMarketplace={() => {}}
              communityExtensions={communityExtensions}
              marketplace={marketplace}
              market={{ catalog, themes, installed, marketFailures, extensions, communityExtensions }}
              connected={extra.connected ?? true}
              restart={extra.restart}
              send={send}
            />
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
const send = (m: ClientMessage) => void sent.push(m)
function open(change: Partial<State> = {}, more: Extra = {}) {
  state = { ...initialState, installed: [item('Git'), item('Notes'), nord], extensions: [info('Git'), info('Notes')], communityExtensions: true, ...change }
  sent = []
  extra = more
  draw()
}
// What the core says next, as the window hears it (main.tsx), drawn.
const core = (...messages: CoreMessage[]) => {
  for (const m of messages) {
    if (m.type === 'market.installed' || m.type === 'market.installFailed') act(() => installAnswered(m))
    state = reduce(state, m)
  }
  draw()
}
const checked = (entries: MarketEntry[], change: object = {}): CoreMessage => ({ type: 'marketplace.catalog', entries, checkedAt: NOW - 2 * HOUR, ...change })
const wrote = (id: string, version = '1.1.0'): CoreMessage => ({
  type: 'market.installed',
  items: state.installed!.map((i) => (i.id === id ? { ...i, version, tag: `v${version}`, updatedAt: `2026-12-25T12:00:00.000Z` } : i)),
})

const group = () => document.getElementById('section-item-updates')
const rows = () => [...group()!.querySelectorAll('[data-row-name]')].slice(1).map((row) => row.parentElement!)
const row = (name: string) => rows().find((r) => r.querySelector('[data-row-name]')!.firstChild!.textContent === name)!
const head = () => group()!.querySelector('[data-row-name]')!.firstChild!.textContent
const status = () => group()!.querySelector('[role="status"]')!.textContent
const button = (label: string, within: Element = group()!) => [...within.querySelectorAll('button')].find((b) => b.textContent === label)
const click = (b: HTMLButtonElement | undefined) => act(async () => b!.click())
const dialog = () => document.querySelector('[role="alertdialog"]')!
const answer = (ok: boolean) => click([...dialog().querySelectorAll('button')].at(ok ? -1 : -2))
const installs = () => sent.filter((m) => m.type === 'market.install')

test('opening the page asks only for the last check, from disk, and Check now asks for a real one', async () => {
  open()
  expect(sent).toEqual([{ type: 'marketplace.list', saved: true }])
  expect(head()).toBe('Not checked yet')
  // The line under it says when Kothar checks, so no ⓘ stands alone there; and the section keeps its gap above.
  expect(status()).toBe(CHECKS_ONLY)
  expect(group()!.querySelector('[data-row-more]')).toBeNull()
  expect(group()!.matches(':first-child')).toBe(false)
  expect(rows()).toEqual([])
  core(checked([entry('Git', '1.0.0')], { saved: true }))
  expect([head(), status()]).toEqual(['Everything is up to date', 'Checked 2h ago.'])
  // Drawn again and again, nothing more is asked.
  expect(sent).toHaveLength(1)
  await click(button('Check now'))
  expect(sent.at(-1)).toEqual({ type: 'marketplace.list' })
  expect(status()).toBe('Checking…')
  expect(button('Check now')!.disabled).toBe(true)
  core(checked([entry('Git')], { checkedAt: NOW }))
  expect([head(), status()]).toEqual(['1 update available', 'Checked just now.'])
})

test('a first check waits for the real answer, not for the one from disk', async () => {
  open()
  await click(button('Check now'))
  core(checked([entry('Git')], { saved: true }))
  expect(status()).toBe('Checking…')
  core(checked([entry('Git')], { checkedAt: NOW }))
  expect(status()).toBe('Checked just now.')
})

test('lists extensions and themes with a newer version, as many as the Marketplace counts, with what changed', () => {
  const local = item('Mine', { source: 'local', path: '/mine', repo: undefined, tag: undefined })
  open({ installed: [item('Git'), item('Notes'), nord, local] })
  core(checked([entry('Notes', '1.0.0'), entry('Git'), nordEntry, entry('Mine', '9.0.0')]))
  expect(head()).toBe('2 updates available')
  expect(rows().map((r) => r.querySelector('[data-row-name]')!.textContent)).toEqual(['Git1.0.0 → 1.1.0See changes', 'Nord1.0.0 → 2.0.0See changes'])
  expect(row('Git').querySelector('a')!.href).toBe('https://github.com/someone/Git/compare/v1.0.0...v1.1.0')
  const market = { ...state, themes: [] }
  expect(updatesOf(market)).toHaveLength(shownRows(market, 'extension', 'updates', '').length + shownRows(market, 'theme', 'updates', '').length)
  expect(document.body.textContent).not.toContain('built in')
})

test('Update all is there from two updates up; with one, its own Update is the main button', () => {
  open()
  core(checked([entry('Git')]))
  expect(button('Update all')).toBeUndefined()
  core(checked([entry('Git'), entry('Notes')]))
  expect(button('Update all')).toBeTruthy()
})

test("a check that can't be answered keeps the last list, with its age and why", async () => {
  open()
  core(checked([entry('Git')]))
  core({ type: 'marketplace.catalog', error: "Couldn't reach the marketplace: fetch failed" })
  expect(head()).toBe('1 update available')
  expect(status()).toBe("Couldn't reach the Marketplace. Check your connection and try again. Last checked 2h ago.")
  online = false
  act(() => void window.dispatchEvent(new Event('offline')))
  expect(status()).toBe("You're offline. Try again once you're back online. Last checked 2h ago.")
  // An update from the kept list still goes, and leaves it once it's in.
  await click(button('Update'))
  await answer(true)
  expect(installs()).toHaveLength(1)
  core(wrote('Git'))
  expect(rows()).toEqual([])
})

test('older releases standing in for an unanswered check say so', () => {
  open()
  core(checked([entry('Git', '1.1.0', {}, { asOf: NOW - 2 * HOUR, retryAt: 0 })]))
  expect(status()).toBe('Can’t check right now. Last checked 2h ago.')
})

test('nothing known at all says it couldn’t check; one it couldn’t read never counts as up to date', () => {
  open()
  core({ type: 'marketplace.catalog', error: "GitHub's hourly limit is used up." })
  expect([head(), status()]).toEqual(['Couldn’t check for updates', "GitHub's hourly limit is used up."])
  core(checked([entry('Git', '1.0.0'), { ...entry('Notes'), latest: undefined, problem: 'x' }]))
  expect([head(), status()]).toEqual(['No updates found', 'Couldn’t check Notes. Checked 2h ago.'])
})

test('with the Marketplace off it asks nothing and lists nothing; with nothing installed from it, it isn’t there', () => {
  open({ marketplace: false, catalog: { entries: [entry('Git')] } })
  expect(sent).toEqual([])
  expect(group()!.textContent).toBe('UpdatesTurn on the Marketplace to check for updates.')
  open({ installed: [item('Mine', { source: 'local' })] })
  expect(group()).toBeNull()
  expect(sent).toEqual([])
})

test('says under ⓘ that nothing is checked by itself', () => {
  open()
  core(checked([entry('Git')]))
  expect(group()!.querySelector('[data-row-more]')).toBeTruthy()
  expect(CHECKS_ONLY).toBe('Kothar checks only when you click Check now or open the Marketplace.')
})

test('Update asks once, says it stays on, and sends what was shown for the core to hold it to', async () => {
  open()
  core(checked([entry('Git', '1.1.0', { uses: ['panels', 'network'], background: true })]))
  await click(button('Update'))
  const text = dialog().textContent!
  expect(text).toContain('Update Git to 1.1.0?1.0.0 → 1.1.0See changesNow also asks for')
  expect([...dialog().querySelectorAll('[data-tags] > li')].map((li) => li.textContent)).toEqual(['Network, new', 'Runs in background, new'])
  expect(text).toContain(
    'Git stays on with 1.1.0. If any other version arrives, or it asks for more than you see here, it turns off until you turn it on again.\n\n1.1.0 starts when Kothar restarts.\n\nKothar doesn’t review updates.',
  )
  await answer(false)
  expect(installs()).toEqual([])
  await click(button('Update'))
  await answer(true)
  expect(installs()).toEqual([
    {
      type: 'market.install',
      kind: 'extension',
      id: 'Git',
      confirmed: { tag: 'v1.1.0', version: '1.1.0', main: 'code of Git 1.1.0', added: ['network'], background: true },
    },
  ])
})

test('says which new versions start without a restart', async () => {
  const live = info('Git', {}, { updatesLive: true })
  open({ extensions: [live, info('Notes')] })
  core(checked([entry('Git'), entry('Notes')]))
  await click(button('Update all'))
  expect(dialog().textContent).toContain('New versions start without a restart, once the extension isn’t busy.\n\nThe new version of Notes starts when Kothar restarts.')
  await answer(false)
  open({ extensions: [live], installed: [item('Git')] })
  core(checked([entry('Git', '1.1.0')]))
  await click(button('Update'))
  expect(dialog().textContent).toContain('1.1.0 starts without a restart, once Git isn’t busy.')
  await answer(false)
  // A chat of its own loads only as Kothar starts.
  open({ extensions: [live], installed: [item('Git')] })
  core(checked([entry('Git', '1.1.0', { uses: ['chats'] })]))
  await click(button('Update'))
  expect(dialog().textContent).toContain('1.1.0 starts when Kothar restarts.')
  await answer(false)
})

test('for one that’s off, the question marks as new what the user never approved, though it’s installed already', async () => {
  // Turned off by an update to 1.1.0 that asked for more; now 1.2.0 asks for the same as 1.1.0.
  const off = info('Git', { enabled: false }, { version: '1.1.0', uses: ['panels', 'run'], background: true })
  open({ installed: [item('Git', { version: '1.1.0' })], extensions: [off] })
  core(checked([entry('Git', '1.2.0', { uses: ['panels', 'run'], background: true })]))
  await click(button('Update'))
  expect([...dialog().querySelectorAll('[data-tags] > li')].map((li) => li.textContent)).toEqual(['Programs, new', 'Runs in background, new'])
  expect(dialog().textContent).toContain('Git stays off.')
})

test('for one never turned on, the question lists everything it asks for, none of it as new', async () => {
  open({ extensions: [info('Git', { enabled: false }, { approved: undefined }), info('Notes')] })
  core(checked([entry('Git')]))
  await click(button('Update'))
  expect(dialog().textContent).toContain('See changesAsks for')
  expect([...dialog().querySelectorAll('[data-tags] > li')].map((li) => li.textContent)).toEqual(['Panels'])
})

test('the confirmation says what turns off and what stays off, and sends no promise for those', async () => {
  open({ extensions: [info('Git'), info('Notes', { enabled: false })] })
  // Git's listing doesn't say which code it has, so the core couldn't hold it to that.
  core(checked([entry('Git', '1.1.0', { main: undefined }), entry('Notes')]))
  await click(button('Update all'))
  expect(dialog().textContent).toContain('Git turns off until you turn it on again.\n\nExtensions that are off stay off.\n\nKothar doesn’t review updates.')
  await answer(true)
  expect(installs().map((m) => 'confirmed' in m)).toEqual([false, false])
})

test('with community extensions off, updates still go and the confirmation says none runs', async () => {
  open({ communityExtensions: false })
  core(checked([entry('Git')]))
  await click(button('Update'))
  expect(dialog().textContent).toContain('Community extensions are off, so none of them runs until you turn those on.')
})

test('Update all asks once for all; one that fails keeps its row with why, the rest go, and one line says how it went', async () => {
  open()
  core(checked([entry('Git', '1.1.0', { uses: ['panels', 'run'] }), entry('Notes'), nordEntry]))
  await click(button('Update all'))
  expect(dialog().textContent).toContain('Update 3 items?')
  expect([...dialog().querySelectorAll('[data-update-item]')].map((li) => li.textContent)).toEqual([
    'Git1.0.0 → 1.1.0See changesNow also asks forPrograms, new',
    'Nord1.0.0 → 2.0.0See changes',
    'Notes1.0.0 → 1.1.0See changes',
  ])
  await answer(true)
  expect(installs().map((m) => (m as { id: string }).id)).toEqual(['Git', 'Nord', 'Notes'])
  expect(rows().map((r) => r.querySelector('button')!.textContent)).toEqual(['Updating…', 'Updating…', 'Updating…'])

  core(wrote('Git'))
  expect(rows()).toHaveLength(2)
  core({ type: 'market.installFailed', kind: 'theme', id: 'Nord', error: "Couldn't reach Nord.json in someone/Nord: it took too long" })
  expect(button('Try again', row('Nord'))!.disabled).toBe(false)
  expect(status()).toBe('Checked 2h ago.')
  // The next one that works doesn't wipe the failure away.
  core(wrote('Notes'))
  expect(rows().map((r) => r.querySelector('[data-row-name]')!.firstChild!.textContent)).toEqual(['Nord'])
  expect(row('Nord').textContent).toContain('The Marketplace took too long. Try again.')
  expect(status()).toBe('Updated 2 items. 1 item couldn’t update. Checked 2h ago.')

  await click(button('Try again'))
  await answer(true)
  core(wrote('Nord', '2.0.0'))
  expect([head(), status()]).toEqual(['Everything is up to date', 'Updated Nord. Checked 2h ago.'])
})

test('losing Kothar mid-update forgets it was under way, so its button comes back', async () => {
  open()
  core(checked([entry('Git')]))
  await click(button('Update'))
  await answer(true)
  // What the window does as the connection drops (main.tsx).
  act(dropLookUps)
  extra = { connected: false }
  draw()
  expect(button('Update')!.disabled).toBe(true)
  extra = {}
  draw()
  expect(button('Update')!.disabled).toBe(false)
})

test('a release newer than the list knew of is never offered back as an older update', async () => {
  open()
  core(checked([entry('Git')]))
  await click(button('Update'))
  await answer(true)
  core(wrote('Git', '1.2.0'))
  expect([head(), rows().length]).toEqual(['Everything is up to date', 0])
})

test('one restart notice covers every update that needs one', () => {
  const changes = ['Git', 'Notes'].map((id) => ({ id, name: id, change: 'update' as const }))
  open({}, { restart: { changes, canRestart: true } })
  expect(document.body.textContent!.match(/Restart Kothar to apply changes to/g)).toHaveLength(1)
  expect(document.body.textContent).toContain('Restart Kothar to apply changes to Git, Notes.')
})

test('the Marketplace asks for a real check over a list read from disk, and updates with the same question', async () => {
  open()
  core(checked([entry('Git')], { saved: true }))
  await click(button('Update'))
  const inSettings = [dialog().textContent, (await answer(true), installs())]
  sent = []
  // Sent from Settings, it would show as under way here too: start over.
  act(dropLookUps)
  const { catalog, installed, marketFailures, extensions } = state
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <MarketplaceDialog open close={() => {}} startKind="extension" market={{ catalog, installed, marketFailures, extensions, communityExtensions: true }} connected send={send} />
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  expect(sent).toEqual([{ type: 'marketplace.list' }])
  await click(button('Update to 1.1.0', document.body))
  expect([dialog().textContent, (await answer(true), installs())]).toEqual(inSettings)
})

const GIT_PAGE = { page: 'extension:Git' } as const
const panel = () => document.querySelector('[role="tabpanel"]')!
const dotted = () => [...document.querySelectorAll<HTMLElement>('[data-installed-row]')].filter((r) => r.querySelector('[data-update-dot]')).map((r) => r.dataset.installedRow)

test("an extension's own page shows its new version with Update, and its row a dot, from the last check on disk", async () => {
  open({}, GIT_PAGE)
  // Settings asks for it itself, so nobody has to open the Marketplace first.
  expect(sent.filter((m) => m.type === 'marketplace.list')).toEqual([{ type: 'marketplace.list', saved: true }])
  expect([dotted(), button('Update', panel())]).toEqual([[], undefined])
  core(checked([entry('Git'), entry('Notes', '1.0.0')], { saved: true }))
  expect(dotted()).toEqual(['Git'])
  expect(panel().textContent).toContain('Git1.0.0 → 1.1.0See changes')
  await click(button('Update', panel()))
  expect(dialog().textContent).toContain('Update Git to 1.1.0?')
  await answer(true)
  expect(installs()).toEqual([{ type: 'market.install', kind: 'extension', id: 'Git', confirmed: { tag: 'v1.1.0', version: '1.1.0', main: 'code of Git 1.1.0', added: [] } }])
  expect(button('Updating…', panel())!.disabled).toBe(true)
  core({ type: 'market.installFailed', kind: 'extension', id: 'Git', error: "Couldn't reach main.mjs in someone/Git: it took too long" })
  expect(button('Try again', panel())).toBeTruthy()
  expect(panel().textContent).toContain('The Marketplace took too long. Try again.')
  core(wrote('Git'))
  expect([dotted(), button('Update', panel()), button('Try again', panel())]).toEqual([[], undefined, undefined])
})

test('Not now quiets that version alone: the dot goes and stays gone, Update stays, and the next version is offered again', async () => {
  open({}, GIT_PAGE)
  core(checked([entry('Git')]))
  await click(button('Not now', panel()))
  expect([dotted(), button('Not now', panel())]).toEqual([[], undefined])
  expect(button('Update', panel())!.disabled).toBe(false)
  act(() => root.unmount())
  root = createRoot(container)
  draw()
  expect(dotted()).toEqual([])
  core(checked([entry('Git', '1.2.0')]))
  expect(dotted()).toEqual(['Git'])
  expect(button('Not now', panel())).toBeTruthy()
})

test('one that’s off keeps its Update on its page; with the Marketplace off there’s none, and no dot', () => {
  open({ extensions: [info('Git', { enabled: false })] }, GIT_PAGE)
  core(checked([entry('Git')]))
  expect(button('Update', panel())).toBeTruthy()
  open({ extensions: [info('Git')], marketplace: false, catalog: { entries: [entry('Git')] } }, GIT_PAGE)
  expect([dotted(), button('Update', panel()), sent.filter((m) => m.type === 'marketplace.list')]).toEqual([[], undefined, []])
})

test('its own one-off update and a new version share one Updates section, and "Up to date" never stands beside a new version', () => {
  open({ extensions: [info('Git', { upgrade: { status: 'current' } })] }, GIT_PAGE)
  expect(panel().textContent).toContain('Up to date')
  core(checked([entry('Git')]))
  expect(panel().textContent).not.toContain('Up to date')
  open({ extensions: [info('Git', { upgrade: { status: 'available', version: 1, title: 'Sort notes', muted: true } })] }, GIT_PAGE)
  core(checked([entry('Git')]))
  expect(panel().querySelectorAll('section[aria-label="Updates"]')).toHaveLength(1)
  expect(panel().textContent).toContain('Update available: Sort notes')
  expect([...panel().querySelectorAll('button')].filter((b) => b.textContent === 'Update')).toHaveLength(2)
})
