// @vitest-environment jsdom
// Home's first welcome suggests a few community extensions (suggested-extensions.tsx), each with a switch.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { SUGGESTED_EXTENSIONS, type ClientMessage, type ExtensionInfo } from '@kothar/core/shared'
import { ConfirmDialog } from '../controls.tsx'
import chatSource from '../chat.tsx?raw'
import mainSource from '../main.tsx?raw'
import { EmptyChat } from './empty-chat.tsx'
import type { SuggestedExtensionsProps } from './suggested-extensions.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
const sent: ClientMessage[] = []
beforeEach(() => {
  sent.length = 0
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const notes = (enabled: boolean): ExtensionInfo => ({
  id: 'notes',
  name: 'Notes',
  description: 'Markdown notes.',
  enabled,
  settings: [],
  values: {},
  community: { version: '1.0.0', author: 'Kothar', uses: ['settings'], source: 'marketplace', repo: 'billwang7599/kothar-notes', running: '1.0.0' },
})

function render({ home = true, suggestions = {} as Partial<SuggestedExtensionsProps> | null } = {}) {
  const props: SuggestedExtensionsProps = {
    extensions: [],
    communityExtensions: false,
    marketFailures: {},
    offline: false,
    connected: true,
    send: (m) => sent.push(m),
    ...suggestions,
  }
  act(() =>
    root.render(
      <Tooltip.Provider>
        <EmptyChat chatId="main" name="Home" home={home} canAttach={false} connected suggestions={suggestions ? props : undefined} />
        <ConfirmDialog />
      </Tooltip.Provider>,
    ),
  )
}
const group = () => host.querySelector('[data-suggested-extensions]')
const switchOf = (name: string) => host.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${name}"]`)!
const lineOf = (id: string) => host.querySelector(`[data-suggested="${id}"] [data-suggested-line]`)?.textContent
const confirmText = () => document.querySelector('[role="alertdialog"]')?.textContent ?? ''
const answer = async (ok: boolean) => {
  const [cancel, confirming] = [...document.querySelector('[role="alertdialog"]')!.querySelectorAll('button')]
  await act(async () => (ok ? confirming : cancel)!.click())
}
const flip = (name: string) => act(async () => switchOf(name).click())

test('Home’s first welcome suggests a few community extensions under their own switch, and sends nothing by showing them', () => {
  render()
  expect(group()?.getAttribute('aria-label')).toBe('Community extensions')
  const rows = [...host.querySelectorAll('[data-suggested]')].map((li) => li.getAttribute('data-suggested'))
  expect(rows).toEqual(SUGGESTED_EXTENSIONS.map((s) => s.id))
  expect(rows.length).toBeGreaterThanOrEqual(3)
  expect(rows.length).toBeLessThanOrEqual(4)
  // The master switch is there too, so the idea has a name; it's off on a new install.
  expect(switchOf('Community extensions').getAttribute('aria-checked')).toBe('false')
  for (const s of SUGGESTED_EXTENSIONS) {
    expect(switchOf(s.name).getAttribute('aria-checked')).toBe('false')
    expect(lineOf(s.id)).toBe(s.line)
  }
  expect(host.querySelector('[data-suggested-more]')?.textContent).toMatch(/^Find more in the Marketplace, in Settings/)
  expect(sent).toEqual([])
})

test('only Home gets them, and only while the Marketplace is on', () => {
  render({ home: false })
  expect(group()).toBeNull()
  render({ suggestions: null })
  expect(group()).toBeNull()
  // Home's welcome shows only while Home has no messages, and chat.tsx draws it only then, with the Marketplace on.
  expect(chatSource).toContain('{chat.items.length === 0 && !chat.draft && (')
  expect(mainSource).toContain('market={marketplaceOn && !extensionsSetUp(state.workFolder.setup) ? homeMarket : undefined}')
})

test('each suggestion says what its extension’s own manifest says first, so Git reads the same everywhere', () => {
  render()
  const git = SUGGESTED_EXTENSIONS.find((s) => s.id === 'git')!
  // kothar-git's manifest.json: "A Git tab for spaces with git folders: each checkout's branch, changes and pull request, …"
  expect(git.line).toBe("A Git tab for spaces with git folders: each checkout's branch, changes and pull request.")
  expect(group()!.textContent).toContain(git.line)
})

test('turning one on asks once, then installs and turns it on; Cancel sends nothing', async () => {
  render()
  await flip('Git')
  expect(confirmText()).toContain('Turn on Git?')
  expect(confirmText()).toContain('github.com/billwang7599/kothar-git')
  expect(confirmText()).toContain('Community extensions are off, so this turns them on too.')
  await answer(false)
  expect(sent).toEqual([])
  await flip('Git')
  await answer(true)
  expect(sent).toEqual([{ type: 'market.installSuggested', id: 'git' }])
  // Installing: the switch stays on and can't be pressed again.
  expect(switchOf('Git').getAttribute('aria-checked')).toBe('true')
  expect(switchOf('Git').disabled).toBe(true)
  expect(lineOf('git')).toBe('Installing…')
})

test('a failed install says why and its switch goes back off', async () => {
  render()
  await flip('Research')
  await answer(true)
  render({ suggestions: { marketFailures: { 'extension:deep-research': { error: 'Couldn’t reach GitHub.', count: 1 } } } })
  expect(switchOf('Research').getAttribute('aria-checked')).toBe('false')
  expect(host.querySelector('[data-suggested="deep-research"]')?.textContent).toContain('Couldn’t install it. Couldn’t reach GitHub.')
})

test('one already installed turns on with the Marketplace’s confirm and off at once', async () => {
  render({ suggestions: { extensions: [notes(false)], communityExtensions: true } })
  await flip('Notes')
  expect(confirmText()).toContain('Turn on Notes 1.0.0?')
  await answer(true)
  expect(sent).toEqual([{ type: 'extension.setEnabled', extensionId: 'notes', enabled: true }])
  sent.length = 0
  render({ suggestions: { extensions: [notes(true)], communityExtensions: true } })
  expect(switchOf('Notes').getAttribute('aria-checked')).toBe('true')
  await flip('Notes')
  expect(sent).toEqual([{ type: 'extension.setEnabled', extensionId: 'notes', enabled: false }])
})

test('the master switch asks before turning community extensions on', async () => {
  render()
  await flip('Community extensions')
  expect(confirmText()).toContain('Turn on community extensions?')
  await answer(true)
  expect(sent).toEqual([{ type: 'communityExtensions.setEnabled', enabled: true }])
})

test('offline: a quiet line, and only what’s installed can be switched', () => {
  render({ suggestions: { offline: true, extensions: [notes(true)], communityExtensions: true } })
  expect(host.querySelector('[data-suggested-more]')?.textContent).toBe('You’re offline. Turn these on once you’re back.')
  expect(switchOf('Git').disabled).toBe(true)
  expect(switchOf('Notes').disabled).toBe(false)
  expect(sent).toEqual([])
})
