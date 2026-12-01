// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionInfo } from '@kothar/core/shared'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { rememberExtensionTab } from './settings/extension-tabs.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let scrolled: string[]

beforeEach(() => {
  localStorage.clear()
  rememberExtensionTab('built-in')
  scrolled = []
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    scrolled.push(this.id)
  })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const git: ExtensionInfo = {
  id: 'git',
  name: 'Git',
  description: 'Commits and checks.',
  enabled: true,
  settings: [{ key: 'checkCommands', label: 'Check commands', type: 'text', default: '' }],
  values: { checkCommands: '' },
}
const counter: ExtensionInfo = {
  id: 'counter',
  name: 'Counter',
  description: 'Counts words.',
  enabled: true,
  settings: [{ key: 'limit', label: 'Word limit', type: 'number', default: 10 }],
  values: { limit: 10 },
  community: { version: '1.0.0', author: 'Someone', uses: ['panels'], source: 'marketplace', repo: 'someone/counter' },
}

function Harness({ start, extensions }: { start: SettingsPage; extensions: ExtensionInfo[] }) {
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
            contextDefaults={{ agents: true, folders: true, files: true }}
            extensions={extensions}
            modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
            workFolder={{ defaultPath: '/garage/work', canSandbox: true }}
            chooseWorkFolder={() => {}}
            connected
            communityExtensions
            send={() => {}}
          />
        </Tooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  )
}

const render = (start: SettingsPage, extensions = [git, counter]) => act(() => root.render(<Harness start={start} extensions={extensions} />))
const frames = () => act(async () => await new Promise((done) => setTimeout(done, 60)))
const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
const list = () => dialog().querySelector('[role="tablist"][aria-label="Extensions"]') as HTMLElement
const tab = (name: string) => [...list().querySelectorAll('[role="tab"]')].find((t) => t.textContent!.startsWith(name)) as HTMLElement
const selected = () => list().querySelector('[role="tab"][aria-selected="true"]')!.textContent
const panelOf = (id: string) => document.getElementById(id)!.closest('[role="tabpanel"]') as HTMLElement
const shown = (id: string) => !panelOf(id).hasAttribute('hidden')
const heading = () => dialog().querySelector('h2:not(.sr-only)')?.textContent
const button = (text: string) => [...dialog().querySelectorAll('button')].find((b) => b.textContent === text) as HTMLElement

test('Extensions has Built-in first and selected, then Community with its count; each tab is a labelled tabpanel', () => {
  render('extensions')
  expect([...list().querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(['Built-in', 'Community1'])
  expect(selected()).toBe('Built-in')
  expect(shown('setting-extension-git')).toBe(true)
  expect(shown('setting-extension-counter')).toBe(false)
  expect(tab('Built-in').getAttribute('aria-controls')).toBe(panelOf('setting-extension-git').id)
  // The Community tab has the master switch, the warning and the Marketplace.
  const community = panelOf('section-community-hub')
  expect(community.querySelector('[role="switch"][aria-label="Community extensions"]')).toBeTruthy()
  expect(community.querySelector('#section-marketplace')).toBeTruthy()
  expect(panelOf('section-built-in-extensions').querySelector('#section-marketplace')).toBeNull()
})

test('arrow keys move between the tabs, and a click picks one', async () => {
  render('extensions')
  act(() => tab('Built-in').focus())
  act(() => void tab('Built-in').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  // Radix moves focus on the next task.
  await frames()
  expect(document.activeElement).toBe(tab('Community'))
  expect(selected()).toBe('Community1')
  expect(shown('setting-extension-counter')).toBe(true)
  act(() => void tab('Built-in').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })))
  expect(selected()).toBe('Built-in')
})

test('a link or a search result for a community extension opens the Community tab and scrolls to it', async () => {
  render('extensions#setting-extension-counter')
  await frames()
  expect(selected()).toBe('Community1')
  expect(scrolled).toContain('setting-extension-counter')
  const search = dialog().querySelector('input[type="search"]') as HTMLInputElement
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Git')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const result = [...dialog().querySelectorAll('[aria-label="Matching settings"] button')].find((b) => b.textContent!.startsWith('Git'))!
  act(() => (result as HTMLElement).click())
  await frames()
  expect(selected()).toBe('Built-in')
  expect(scrolled.at(-1)).toBe('setting-extension-git')
})

test('the old Community extensions link opens the Community tab', async () => {
  render('community-extensions')
  await frames()
  expect(selected()).toBe('Community1')
  expect(shown('section-community-hub')).toBe(true)
})

test('a community extension’s Options… and ‹ Extensions come back to the Community tab, focus on its Options…', async () => {
  render('extensions')
  act(() => void tab('Community').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })))
  act(() => (dialog().querySelector('[aria-label="Counter options"]') as HTMLElement).click())
  await frames()
  expect(heading()).toBe('Counter')
  act(() => button('‹ Extensions').click())
  await frames()
  expect(heading()).toBe('Extensions')
  expect(selected()).toBe('Community1')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Counter options')
})

test('a built-in extension’s page reached by link goes back to the Built-in tab', async () => {
  rememberExtensionTab('community')
  render('extension:git')
  await frames()
  act(() => button('‹ Extensions').click())
  await frames()
  expect(selected()).toBe('Built-in')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Git options')
})

test('with no community extension, the Community tab has no count and says so inline', () => {
  render('extensions', [git])
  expect(tab('Community').textContent).toBe('Community')
  expect(panelOf('section-community-hub').textContent).toContain('No community extensions installed.')
})
