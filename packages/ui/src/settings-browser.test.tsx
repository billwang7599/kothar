// @vitest-environment jsdom
// Settings → Browser: Browser is part of Kothar, so it has a page of its own in the nav and is never a row on Extensions.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ExtensionInfo, WorkFolder } from '@kothar/core/shared'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { BROWSER_MORE, BROWSER_TURN_ON, BROWSER_WAITING } from './settings/parts.tsx'
import { searchSettings, settingsIndex } from './settings/search-index.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let scrolled: string[]

beforeEach(() => {
  localStorage.clear()
  scrolled = []
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    scrolled.push(this.id)
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const workFolder: WorkFolder = { defaultPath: '/garage/work', path: '/garage/work', canSandbox: true }
const browser = (enabled: boolean, more: Partial<ExtensionInfo> = {}): ExtensionInfo => ({
  id: 'browser',
  name: 'Browser',
  summary: 'Agents use your Chrome, with your logins',
  description: 'Agents browse in your own Chrome, through the Kothar Chrome extension.',
  enabled,
  settings: [{ key: 'background', label: 'Open tabs in the background', type: 'boolean', default: true }],
  values: { background: true },
  ...more,
})
const git: ExtensionInfo = { id: 'git', name: 'Git', description: 'Commits and checks.', enabled: true, settings: [], values: {} }

function Harness({ start, extensions, sent }: { start: SettingsPage; extensions: ExtensionInfo[]; sent: ClientMessage[] }) {
  const [page, setPage] = useState<SettingsPage>(start)
  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig transition={{ duration: 0 }}>
        <Tooltip.Provider>
          <SettingsDialog
            open
            page={page}
            openPage={setPage}
            close={() => {}}
            engines={[]}
            accounts={[]}
            extensions={extensions}
            modelLists={{ chat: [], workers: [] }}
            workFolder={workFolder}
            chooseWorkFolder={() => {}}
            connected
            send={(m) => void (m.type !== 'toolCost.get' && m.type !== 'extension.settingsView.get' && sent.push(m))}
          />
        </Tooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  )
}

const render = (start: SettingsPage, extensions: ExtensionInfo[] = [browser(false), git]) => {
  const sent: ClientMessage[] = []
  act(() => root.render(<Harness start={start} extensions={extensions} sent={sent} />))
  return sent
}
const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
const activeTab = () => dialog().querySelector('[role="tab"][data-state="active"]')?.textContent
const heading = () => dialog().querySelector('h2:not(.sr-only)')?.textContent
// real-time: revealSetting looks for its anchor over animation frames, which jsdom runs on its own clock.
const frames = () => act(async () => await new Promise((done) => setTimeout(done, 60)))

test('Installed never lists Browser, on or off, nor any other part of Kothar', () => {
  for (const on of [false, true]) {
    render('extensions', [browser(on), git])
    expect(dialog().querySelector('[data-installed-row]')).toBeNull()
    expect(document.getElementById('setting-extension-browser')).toBeNull()
    expect(document.getElementById('setting-extension-git')).toBeNull()
    expect(dialog().querySelector('[aria-label="Browser"][role="switch"]')).toBeNull()
  }
})

test('Browser has its own page in the nav, with Connect Chrome while off, a switch and its options once on, and no ‹ Extensions', () => {
  const sent = render('browser')
  expect(activeTab()).toBe('Browser')
  expect(heading()).toBe('Browser')
  const section = document.getElementById('section-browser')!
  expect(section.textContent).not.toContain('Part of Kothar')
  expect(section.textContent).not.toContain('Built-in extension')
  expect(document.getElementById('settings-back-to-extensions')).toBeNull()
  // Off on a new install: its options wait for the switch.
  expect(section.textContent).toContain('Turn Browser on to change its settings.')
  // Turning it on is the first step of connecting Chrome, so while off it's one button that says so, not a switch.
  expect(section.querySelector('[role="switch"][aria-label="Browser on"]')).toBeNull()
  const connect = [...section.querySelectorAll('button')].find((b) => b.textContent === BROWSER_TURN_ON) as HTMLButtonElement
  act(() => connect.click())
  expect(sent).toEqual([{ type: 'extension.setEnabled', extensionId: 'browser', enabled: true }])

  render('browser', [browser(true, { needs: 'Connect Chrome to use it' }), git])
  // On, the switch is there to turn it off.
  expect(document.querySelector('#section-browser [role="switch"][aria-label="Browser on"]')!.getAttribute('aria-checked')).toBe('true')
  expect(document.getElementById('setting-extension-browser-background')).not.toBeNull()
  expect(document.getElementById('section-browser')!.textContent).toContain('Connect Chrome to use it')
})

test('Browser’s page keeps its description to one line, with how it works behind an ⓘ that repeats none of it', () => {
  render('browser')
  const row = document.getElementById('setting-extension-page-browser')!
  const more = row.querySelector('[data-row-more]') as HTMLElement
  expect(more).not.toBeNull()
  // The ⓘ sits with the description, not after Learn more.
  expect(more.closest('[data-testid="extension-kind"]')).toBeNull()
  expect(BROWSER_MORE).toMatch(/sign-in/)
  expect(BROWSER_MORE).not.toMatch(/your own Chrome|with your logins|tab group|connect Chrome|every space/i)
  expect(BROWSER_MORE.length).toBeLessThan(220)
})

test('old links to Browser’s extension page, its settings and its row on Extensions open its page', async () => {
  for (const link of ['extension:browser', 'extension:browser#setting-extension-browser-background', 'extensions#setting-extension-browser'] as const) {
    scrolled = []
    act(() => root.render(<></>))
    render(link, [browser(true), git])
    await frames()
    expect(activeTab(), link).toBe('Browser')
    expect(heading(), link).toBe('Browser')
  }
  expect(scrolled).toEqual(['section-browser'])
})

test('search finds Browser on its own page, by Chrome too, never as an installed extension', () => {
  const index = settingsIndex({ engines: [], extensions: [browser(true), git] })
  const first = searchSettings(index, 'chrome')[0]
  expect(first).toMatchObject({ page: 'browser', anchor: 'section-browser', label: 'Browser' })
  expect(index.filter((e) => e.page === 'extensions' && e.anchor === 'setting-extension-browser')).toEqual([])
  expect(index.find((e) => e.anchor === 'setting-extension-browser-background')?.page).toBe('browser')
  // A community extension that happens to share the id is an ordinary extension.
  const copy = settingsIndex({ engines: [], extensions: [browser(true, { community: { version: '1.0.0' } as ExtensionInfo['community'] })], communityExtensions: true })
  expect(copy.find((e) => e.anchor === 'setting-extension-page-browser')?.page).toBe('extension:browser')
})

test('while Chrome has never connected, Cancel stands where Connect Chrome was, keeps focus, and the page says waiting only once', () => {
  const sent = render('browser')
  const top = () => [...document.querySelectorAll('#setting-extension-page-browser button')].find((b) => b.textContent === BROWSER_TURN_ON || b.textContent === 'Cancel') as HTMLButtonElement
  expect(top().textContent).toBe(BROWSER_TURN_ON)
  act(() => top().focus())
  act(() => top().click())
  expect(sent.at(-1)).toEqual({ type: 'extension.setEnabled', extensionId: 'browser', enabled: true })

  // On and waiting for Chrome: the same button, now a quiet Cancel, still focused; no switch and no amber line.
  const button = top()
  act(() => root.render(<Harness start="browser" extensions={[browser(true, { needs: BROWSER_WAITING }), git]} sent={sent} />))
  expect(top()).toBe(button)
  expect(top().textContent).toBe('Cancel')
  expect(document.activeElement).toBe(top())
  expect(document.querySelector('#section-browser [role="switch"][aria-label="Browser on"]')).toBeNull()
  expect(document.getElementById('setting-extension-page-browser')!.textContent).not.toContain(BROWSER_WAITING)

  // A double-click on Connect Chrome: its second click lands on Cancel and changes nothing.
  const before = sent.length
  act(() => void top().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 })))
  expect(sent.length).toBe(before)

  // Cancel turns Browser back off, which brings Connect Chrome back, focus and all.
  act(() => top().click())
  expect(sent.at(-1)).toEqual({ type: 'extension.setEnabled', extensionId: 'browser', enabled: false })
  act(() => root.render(<Harness start="browser" extensions={[browser(false), git]} sent={sent} />))
  expect(top()).toBe(button)
  expect(top().textContent).toBe(BROWSER_TURN_ON)
  expect(document.activeElement).toBe(top())
})

test('Browser on after Chrome connected once keeps its switch and its line, whatever it needs now', () => {
  render('browser', [browser(true, { needs: 'Turn on Chrome’s switch' }), git])
  expect(document.querySelector('#section-browser [role="switch"][aria-label="Browser on"]')!.getAttribute('aria-checked')).toBe('true')
  expect(document.getElementById('setting-extension-page-browser')!.textContent).toContain('Turn on Chrome’s switch')
  expect([...document.querySelectorAll('#setting-extension-page-browser button')].some((b) => b.textContent === 'Cancel')).toBe(false)
})
