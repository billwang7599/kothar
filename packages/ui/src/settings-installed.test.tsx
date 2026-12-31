// @vitest-environment jsdom
// Settings' Installed group: each community extension the user installed is a row of its own, by name, as Obsidian
// lists each community plugin; its page has its switch, Updates and Uninstall. Marketplace (its switch and Browse…) comes first.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ExtensionInfo, WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { tileLetter } from './extension-mark.tsx'
import { forgetExtensionIcons, rememberExtensionIcons } from './panel-icons.tsx'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { installedExtensions, updateWaiting } from './settings/community.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  forgetExtensionIcons()
  vi.unstubAllGlobals()
})

const workFolder: WorkFolder = { defaultPath: '/garage/work', path: '/garage/work', canSandbox: true }
const extension = (id: string, name: string, change: Partial<ExtensionInfo> = {}): ExtensionInfo => ({
  id,
  name,
  description: `${name}.`,
  enabled: true,
  settings: [],
  values: {},
  community: { version: '1.0.0', author: 'Someone', uses: [], source: 'marketplace' },
  ...change,
})
const memory: ExtensionInfo = { id: 'memory', name: 'Memory', description: 'Remembers.', enabled: true, alwaysOn: true, settings: [], values: {} }
const notes = extension('notes', 'notes')
const git = extension('git', 'Git', { enabled: false })
const zed = extension('zed', 'Zebra crossing with a very long name that never fits', {
  upgrade: { status: 'available', version: 2, title: 'Sort notes into folders' },
})

function render(extensions: ExtensionInfo[], { page = 'general', communityExtensions = true, sent = [], openMarketplace }: { page?: SettingsPage; communityExtensions?: boolean; sent?: ClientMessage[]; openMarketplace?: (kind?: 'tool' | 'skill') => void } = {}) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsDialog
              open
              page={page}
              openPage={() => {}}
              close={() => {}}
              engines={[]}
              accounts={[]}
              extensions={extensions}
              modelLists={{ chat: [], workers: [] }}
              workFolder={workFolder}
              chooseWorkFolder={() => {}}
              communityExtensions={communityExtensions}
              openMarketplace={openMarketplace}
              connected
              send={(m) => sent.push(m)}
            />
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return sent
}
const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
const installed = () => dialog().querySelector('[data-settings-group="settings-group-installed"]')!
const rows = () => [...installed().querySelectorAll('[role="tab"]')] as HTMLButtonElement[]
const row = (id: string) => dialog().querySelector(`[data-installed-row="${id}"]`) as HTMLButtonElement

test('installedExtensions: community extensions only, by name whatever the case', () => {
  expect(installedExtensions([zed, memory, notes, git]).map((e) => e.id)).toEqual(['git', 'notes', 'zed'])
})

test('updateWaiting: an update offered or failed, unless the user said Not now', () => {
  expect(updateWaiting(zed)).toBe(true)
  expect(updateWaiting(extension('a', 'A', { upgrade: { status: 'available', version: 2, title: 'x', muted: true } }))).toBe(false)
  expect(updateWaiting(extension('a', 'A', { upgrade: { status: 'failed', version: 2, title: 'x', error: 'boom' } }))).toBe(true)
  expect(updateWaiting(extension('a', 'A', { upgrade: { status: 'current' } }))).toBe(false)
  expect(updateWaiting(notes)).toBe(false)
})

test('Installed lists each community extension as a row of its own, by name, never a part of Kothar or one Extensions row', () => {
  render([zed, memory, notes, git])
  expect(rows().map((r) => r.textContent)).toEqual(['Marketplace', 'Git', 'notes', zed.name])
  expect(rows().map((r) => r.textContent)).not.toContain('Extensions')
  expect(dialog().querySelector('[role="tab"][data-installed-row="memory"]')).toBeNull()
})

test('a row shows a letter tile (or its own icon), its name cut with … on one line, and a dot with a tooltip when an update waits', () => {
  rememberExtensionIcons([{ extension: 'git', icon: 'puzzle' as never }])
  render([zed, notes, git])
  expect(row('notes').querySelector('[data-letter-tile]')!.getAttribute('data-letter-tile')).toBe('N')
  expect(row('git').querySelector('[data-letter-tile]')).toBeNull()
  expect(row('git').querySelector('svg')).not.toBeNull()
  const name = row('zed').querySelector('span.truncate')!
  expect(name.className).toContain('min-w-0')
  expect(name.className).not.toMatch(/break-all|break-words|whitespace-normal/)
  const dot = row('zed').querySelector('[data-update-dot]')!
  expect(dot.getAttribute('aria-label')).toBe('Update available')
  expect(dot.hasAttribute('data-hint')).toBe(true)
  expect(row('notes').querySelector('[data-update-dot]')).toBeNull()
  expect(tileLetter('  2fa codes')).toBe('2')
  expect(tileLetter('émoji')).toBe('É')
})

test("one that's on but failed to start gets a red dot naming it, so a Restart that seemed to do nothing isn't a mystery", () => {
  const broken = extension('broken', 'Broken demo', { loadError: 'boom at load' })
  render([broken, notes, git])
  const dot = row('broken').querySelector('[data-failed-dot]')!
  expect(dot.getAttribute('aria-label')).toBe("Couldn't start")
  expect(dot.className).toContain('bg-red')
  expect(row('notes').querySelector('[data-failed-dot]')).toBeNull()
  // Off, it isn't running anyway: no dot.
  render([{ ...broken, enabled: false }])
  expect(row('broken').querySelector('[data-failed-dot]')).toBeNull()
})

test('an extension that is off, or every one while community extensions are off, still shows, muted', () => {
  render([notes, git])
  expect(row('git').className).toContain('text-faint')
  expect(row('notes').className).not.toContain('text-faint')
  render([notes, git], { communityExtensions: false })
  const extensionRows = [...dialog().querySelectorAll('[data-installed-row]')]
  expect(extensionRows).toHaveLength(2)
  for (const r of extensionRows) expect(r.className).toContain('text-faint')
  // The Marketplace row itself is never muted.
  expect(rows()[0]!.className).not.toContain('text-faint')
})

test('clicking a row opens that extension’s page: its switch, its Updates and Uninstall', async () => {
  const sent = render([zed, notes], { page: 'extension:zed' })
  expect(dialog().querySelector('h2:not(.sr-only)')!.textContent).toBe(zed.name)
  expect(row('zed').getAttribute('data-state')).toBe('active')
  expect(dialog().querySelector('[role="switch"][aria-label$=" on"]')).not.toBeNull()
  expect(dialog().textContent).toContain('Sort notes into folders')
  // Its Updates row keeps Update there until it's done, as every extension's page does (Not now is its tab's notice).
  expect([...dialog().querySelectorAll('button')].some((b) => b.textContent === 'Update')).toBe(true)
  const uninstall = [...dialog().querySelectorAll('button')].find((b) => b.textContent === 'Uninstall…')!
  await act(async () => uninstall.click())
  const confirm = document.querySelector('[role="alertdialog"]')!
  expect(confirm.textContent).toContain(`Uninstall ${zed.name}?`)
  await act(async () => [...confirm.querySelectorAll('button')].at(-1)!.click())
  expect(sent.at(-1)).toEqual({ type: 'market.uninstall', kind: 'extension', id: 'zed' })
})

test('Marketplace is the first row of the last group; the Installed heading shows only once something is installed', () => {
  render([memory])
  expect(rows().map((r) => r.textContent)).toEqual(['Marketplace'])
  expect(installed().textContent).not.toContain('Installed')
  render([zed, notes, git])
  expect(rows().map((r) => r.textContent)).toEqual(['Marketplace', 'Git', 'notes', zed.name])
  expect(document.getElementById('settings-group-installed')!.textContent).toBe('Installed')
  expect(rows()[0]!.hasAttribute('data-installed-row')).toBe(false)
})

test('the Marketplace page has Browse… at the very top, then Community extensions, its own switch last under More', () => {
  const openMarketplace = vi.fn()
  render([notes], { page: 'marketplace', openMarketplace })
  const body = dialog().querySelector('[role="tabpanel"] h2')!.parentElement!
  const switches = [...body.querySelectorAll('[role="switch"]')].map((s) => s.getAttribute('aria-label'))
  expect(switches).toEqual(['Community extensions', 'Let Kothar contact the Marketplace'])
  const first = body.querySelector('h2 ~ div > *')!
  expect(first.id).toBe('section-marketplace')
  expect(first.querySelector('[role="switch"]')).toBeNull()
  const browse = [...first.querySelectorAll('button')].find((b) => b.textContent === 'Browse…')!
  act(() => browse.click())
  expect(openMarketplace).toHaveBeenCalled()
  // Not on General any more.
  render([notes], { page: 'general' })
  expect(document.getElementById('section-marketplace')).toBeNull()
  expect(document.getElementById('section-community-hub')).toBeNull()
})
