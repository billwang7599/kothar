// @vitest-environment jsdom
// A few community extensions to start with (suggested-extensions.tsx): setup's group, each with a switch, and Home's
// first welcome, one quiet line of names that open the Marketplace.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { SUGGESTED_EXTENSIONS, type ClientMessage, type ExtensionInfo } from '@kothar/core/shared'
import { ConfirmDialog } from '../controls.tsx'
import { catalogAnswered } from '../market-lookup.ts'
import chatSource from '../chat.tsx?raw'
import mainSource from '../main.tsx?raw'
import { EMPTY_WORDS, EmptyChat } from './empty-chat.tsx'
import { SUGGESTED_LINE, SuggestedExtensions, type SuggestedExtensionsProps } from './suggested-extensions.tsx'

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

// The group as setup shows it once community extensions are on (unfolded), or Home's empty chat with its line.
function render({ home = false, suggestions = {} as Partial<SuggestedExtensionsProps> | null } = {}) {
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
        {home ? (
          <EmptyChat chatId="main" name="Home" home connected suggestions={suggestions ? props : undefined} />
        ) : (
          <SuggestedExtensions {...props} />
        )}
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
// What the Marketplace answers when a suggestion's asks are looked up, before its question.
const listed = () =>
  act(async () =>
    catalogAnswered({
      type: 'marketplace.catalog',
      entries: SUGGESTED_EXTENSIONS.map(({ id, name, repo }) => ({ id, name, repo, kind: 'extension', author: 'Kothar', description: '', latest: { tag: 'v1', version: '1.0.0', uses: ['panels'] } })),
    }),
  )

test('the group suggests a few community extensions under their own switch, and sends nothing by showing them', () => {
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

test('Home’s first welcome names them in one quiet line under its questions: no switches, no panel', () => {
  render({ home: true })
  const line = group()!
  expect(line.tagName).toBe('P')
  expect(line.className).toContain('text-faint')
  expect(line.textContent).toBe(`${SUGGESTED_LINE} ${SUGGESTED_EXTENSIONS.map((s) => s.name).join(' · ')}`)
  expect(host.querySelector('[role="switch"]')).toBeNull()
  expect(host.querySelector('[data-empty-chat]')!.textContent).toMatch(new RegExp(`^${EMPTY_WORDS.home('Home')}`))
  // Each name is a button (to the Marketplace's entry, suggested-opens-entry.test.tsx); showing them sends nothing.
  expect([...line.querySelectorAll('button[data-suggested]')].map((b) => b.textContent)).toEqual(SUGGESTED_EXTENSIONS.map((s) => s.name))
  expect(sent).toEqual([])
})

test('Home leaves out the ones installed already, and the line once all are', () => {
  const installed = (id: string): ExtensionInfo => ({ ...notes(true), id })
  render({ home: true, suggestions: { extensions: [installed('notes')] } })
  expect([...group()!.querySelectorAll('button')].map((b) => b.getAttribute('data-suggested'))).not.toContain('notes')
  render({ home: true, suggestions: { extensions: SUGGESTED_EXTENSIONS.map((s) => installed(s.id)) } })
  expect(group()).toBeNull()
})

test('only Home gets the line, and only while the Marketplace is on', () => {
  act(() => root.render(<Tooltip.Provider><EmptyChat chatId="c1" name="Site" home={false} connected /></Tooltip.Provider>))
  expect(group()).toBeNull()
  render({ home: true, suggestions: null })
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
  // Looked up first, so the question can say what it asks for.
  expect(sent).toEqual([{ type: 'marketplace.list' }])
  expect(lineOf('git')).toBe('Looking it up…')
  await listed()
  expect(confirmText()).toContain('Turn on Git?')
  expect([...document.querySelectorAll('[role="alertdialog"] [data-tag]')].map((tag) => tag.textContent)).toEqual(['Panels'])
  expect(confirmText()).toContain('github.com/billwang7599/kothar-git')
  expect(confirmText()).toContain('Community extensions are off, so this turns them on too.')
  expect(confirmText()).toContain('Kothar installs it from the Marketplace, then starts it.')
  await answer(false)
  expect(sent).toHaveLength(1)
  sent.length = 0
  await flip('Git')
  await listed()
  await answer(true)
  expect(sent).toEqual([{ type: 'marketplace.list' }, { type: 'market.installSuggested', id: 'git', asks: { uses: ['panels'] } }])
  // Installing: the switch stays on and can't be pressed again.
  expect(switchOf('Git').getAttribute('aria-checked')).toBe('true')
  expect(switchOf('Git').disabled).toBe(true)
  expect(lineOf('git')).toBe('Installing…')
})

test('a failed install says why and its switch goes back off', async () => {
  render()
  await flip('Research')
  await listed()
  await answer(true)
  render({ suggestions: { marketFailures: { 'extension:deep-research': { error: 'Couldn’t reach GitHub.', count: 1 } } } })
  expect(switchOf('Research').getAttribute('aria-checked')).toBe('false')
  expect(host.querySelector('[data-suggested="deep-research"]')?.textContent).toContain('Couldn’t install it. Couldn’t reach GitHub.')
})

test('one whose asks can’t be read isn’t installed, and says why', async () => {
  render()
  await flip('Research')
  await act(async () => catalogAnswered({ type: 'marketplace.catalog', error: "GitHub's hourly limit is used up." }))
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(host.querySelector('[data-suggested="deep-research"]')?.textContent).toContain("Couldn’t install it. GitHub's hourly limit is used up.")
  expect(switchOf('Research').getAttribute('aria-checked')).toBe('false')
  expect(sent).toEqual([{ type: 'marketplace.list' }])
})

test('a failed install offline says what to do, not Node’s “fetch failed”', async () => {
  render()
  await flip('Research')
  await listed()
  await answer(true)
  render({ suggestions: { marketFailures: { 'extension:deep-research': { error: "Couldn't reach GitHub: fetch failed", count: 1 } } } })
  const text = host.querySelector('[data-suggested="deep-research"]')?.textContent
  expect(text).toContain("Couldn’t install it. Couldn't reach the Marketplace. Check your connection and try again.")
  expect(text).not.toContain('fetch failed')
})

test('one already installed turns on with the Marketplace’s confirm and off at once', async () => {
  render({ suggestions: { extensions: [notes(false)], communityExtensions: true } })
  await flip('Notes')
  expect(confirmText()).toContain('Turn on Notes 1.0.0?')
  await answer(true)
  expect(sent).toEqual([{ type: 'extension.setEnabled', extensionId: 'notes', enabled: true, asks: { uses: ['settings'] } }])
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
