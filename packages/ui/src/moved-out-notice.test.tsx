// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage, ExtensionInfo, MarketEntry, WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { catalogAnswered } from './market-lookup.ts'
import { MovedOutNotice } from './moved-out-notice.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const GIT = { id: 'git', name: 'Git', repo: 'billwang7599/kothar-git' }
const NOTES = { id: 'notes', name: 'Notes', repo: 'billwang7599/kothar-notes' }
const installedNotes: ExtensionInfo = {
  id: 'notes',
  name: 'Notes',
  description: 'Markdown notes.',
  enabled: true,
  settings: [],
  values: {},
  community: { version: '1.0.0', author: 'Kothar', uses: ['settings'], source: 'marketplace', repo: NOTES.repo },
}

type Options = {
  movedOut?: WorkFolder['movedOut']
  extensions?: ExtensionInfo[]
  failures?: Record<string, { error: string; count: number }>
  communityExtensions?: boolean
  shape?: 'banner' | 'callout'
  covered?: boolean
  needsRestart?: boolean
}

const sent: ClientMessage[] = []
function render({ movedOut, extensions = [], failures = {}, communityExtensions = false, shape = 'callout', covered, needsRestart = true }: Options) {
  act(() =>
    root.render(
      <Tooltip.Provider>
        <MovedOutNotice
          shape={shape}
          covered={covered}
          workFolder={movedOut ? { movedOut } : {}}
          extensions={extensions}
          marketFailures={failures}
          communityExtensions={communityExtensions}
          restart={{ changes: needsRestart ? [{ id: 'notes', name: 'Notes', change: 'start' }] : [], canRestart: true }}
          running={0}
          connected
          send={(m) => sent.push(m)}
        />
        <ConfirmDialog />
      </Tooltip.Provider>,
    ),
  )
}
const notice = () => host.querySelector('[data-moved-out]')
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label)
const confirmText = () => document.querySelector('[role="alertdialog"]')?.textContent ?? ''
const answer = async (ok: boolean) => {
  const [cancel, confirming] = [...document.querySelector('[role="alertdialog"]')!.querySelectorAll('button')]
  await act(async () => (ok ? confirming : cancel)!.click())
}

// What the Marketplace answers when the notice looks up what each asks for.
const LISTED: MarketEntry[] = [
  ...[GIT, NOTES, { id: 'home', name: 'Home', repo: 'billwang7599/kothar-home' }].map(
    (m): MarketEntry => ({ ...m, kind: 'extension', author: 'Kothar', description: '', latest: { tag: 'v1', version: '1.0.0', uses: ['panels', 'settings'] } }),
  ),
]
LISTED[0]!.latest = { ...LISTED[0]!.latest!, uses: ['run', 'panels'], background: true }
const listed = (entries = LISTED) => act(async () => catalogAnswered({ type: 'marketplace.catalog', entries }))
const installs = () => sent.filter((m) => m.type === 'movedOut.install')
const tags = () => [...document.querySelectorAll('[role="alertdialog"] [data-tag]')].map((tag) => tag.textContent)
beforeEach(() => {
  sent.length = 0
})

test('shows nothing to an install that was offered nothing', () => {
  render({})
  expect(host.textContent).toBe('')
})

test('offers both in one calm notice, with an Install each and one Not now for both', () => {
  render({ movedOut: [GIT, NOTES] })
  expect(notice()?.textContent).toContain('Git and Notes are now in the Marketplace. Everything you had in them is kept.')
  expect(notice()?.getAttribute('role')).toBe('status')
  expect(button('Install Git')).toBeTruthy()
  expect(button('Install Notes')).toBeTruthy()
  act(() => button('Not now')!.click())
  expect(sent).toEqual([
    { type: 'movedOut.dismiss', id: 'git' },
    { type: 'movedOut.dismiss', id: 'notes' },
  ])
})

test('asks once before installing, then shows it installing, and a failure in plain words with Try again', async () => {
  render({ movedOut: [NOTES] })
  expect(notice()?.textContent).toContain('Notes is now in the Marketplace. Everything you had in it is kept.')
  await act(async () => button('Install')!.click())
  // What it asks for is looked up first; clicking again meanwhile asks nothing twice.
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(notice()?.querySelector('[aria-label="Looking it up"]')).not.toBeNull()
  await act(async () => button('Install')!.click())
  expect(sent).toEqual([{ type: 'marketplace.list' }])
  await listed()
  expect(confirmText()).toContain('Install Notes?')
  expect(tags()).toEqual(['Panels', 'Settings'])
  expect(confirmText()).toContain('From github.com/billwang7599/kothar-notes.')
  expect(confirmText()).toContain('Community extensions are off, so this turns them on too.')
  await answer(false)
  expect(installs()).toEqual([])

  await act(async () => button('Install')!.click())
  await listed()
  await answer(true)
  expect(installs()).toEqual([{ type: 'movedOut.install', id: 'notes', asks: { uses: ['panels', 'settings'] } }])
  expect(notice()?.textContent).toContain('Installing Notes…')
  expect(button('Install')).toBeUndefined()

  render({ movedOut: [NOTES], failures: { 'extension:notes': { error: "Couldn't reach the marketplace: it took too long", count: 1 } } })
  expect(notice()?.textContent).toContain("Couldn't install Notes. The Marketplace took too long. Try again.")
  expect(button('Try again')).toBeTruthy()
})

test('once installed, it says installing until it runs, and nothing of a restart it does not need', () => {
  const starting = { ...installedNotes, community: { ...installedNotes.community!, switching: {} } }
  render({ movedOut: [NOTES], extensions: [starting], communityExtensions: true, needsRestart: false })
  expect(notice()?.textContent).toContain('Installing Notes…')
  render({ movedOut: [NOTES], extensions: [installedNotes], communityExtensions: true, needsRestart: false })
  expect(notice()).toBeNull()
})

test('one that waits for a restart: Settings says to restart and the chat pane leaves it to the restart banner', () => {
  render({ movedOut: [NOTES], extensions: [installedNotes], communityExtensions: true })
  expect(notice()?.textContent).toContain('Notes is installed. Restart Kothar to start it.')
  expect(button('Restart')).toBeTruthy()
  render({ movedOut: [NOTES], extensions: [installedNotes], communityExtensions: true, shape: 'banner' })
  expect(notice()).toBeNull()
  // With Git still offered, Settings asks for the restart first; the chat pane keeps offering Git.
  render({ movedOut: [GIT, NOTES], extensions: [installedNotes], communityExtensions: true })
  expect(notice()?.textContent).toContain('Notes is installed. Restart Kothar to start it.')
  render({ movedOut: [GIT, NOTES], extensions: [installedNotes], communityExtensions: true, shape: 'banner' })
  expect(notice()?.textContent).toContain('Git is now in the Marketplace.')
})

test('with Settings open the chat banner steps aside for Settings, and comes back, still installing, when it closes', async () => {
  render({ movedOut: [NOTES], shape: 'banner' })
  expect(notice()?.textContent).toContain('Notes is now in the Marketplace.')
  render({ movedOut: [NOTES], shape: 'banner', covered: true })
  expect(notice()).toBeNull()
  // Settings' own callout isn't covered by itself.
  render({ movedOut: [NOTES], covered: true })
  expect(notice()?.textContent).toContain('Notes is now in the Marketplace.')
  render({ movedOut: [NOTES], shape: 'banner', covered: false })
  expect(notice()?.textContent).toContain('Notes is now in the Marketplace.')
  // An install sent from the banner is still followed after Settings opens and closes over it.
  await act(async () => button('Install')!.click())
  await listed()
  await answer(true)
  expect(notice()?.textContent).toContain('Installing Notes…')
  render({ movedOut: [NOTES], shape: 'banner', covered: true })
  expect(notice()).toBeNull()
  render({ movedOut: [NOTES], shape: 'banner', covered: false })
  expect(notice()?.textContent).toContain('Installing Notes…')
})

test('offers more than two in one notice with one Install all, which asks once for every one and installs each', async () => {
  const HOME = { id: 'home', name: 'Home', repo: 'billwang7599/kothar-home' }
  render({ movedOut: [GIT, NOTES, HOME] })
  expect(notice()?.textContent).toContain('Git, Notes and Home are now in the Marketplace. Everything you had in them is kept.')
  expect(button('Install Git')).toBeUndefined()
  await act(async () => button('Install all')!.click())
  await listed()
  expect(confirmText()).toContain('Install 3 extensions?')
  expect(tags()).toEqual(['Programs', 'Panels', 'Settings', 'Runs in background'])
  expect(confirmText()).toContain('github.com/billwang7599/kothar-git, github.com/billwang7599/kothar-notes, github.com/billwang7599/kothar-home')
  expect(confirmText()).toContain('They start with everything they had.')
  await answer(false)
  expect(installs()).toEqual([])
  await act(async () => button('Install all')!.click())
  await listed()
  await answer(true)
  expect(installs()).toEqual([
    { type: 'movedOut.install', id: 'git', asks: { uses: ['run', 'panels'], background: true } },
    { type: 'movedOut.install', id: 'notes', asks: { uses: ['panels', 'settings'] } },
    { type: 'movedOut.install', id: 'home', asks: { uses: ['panels', 'settings'] } },
  ])
  expect(notice()?.textContent).toContain('Installing Git…')
})

test('installs nothing whose asks it can’t show: it says why, and Try again looks it up afresh', async () => {
  render({ movedOut: [NOTES] })
  await act(async () => button('Install')!.click())
  await act(async () => catalogAnswered({ type: 'marketplace.catalog', error: "Couldn't reach the marketplace: it took too long" }))
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(notice()?.textContent).toContain("Couldn't install Notes. The Marketplace took too long. Try again.")
  await act(async () => button('Try again')!.click())
  await listed()
  await answer(true)
  expect(installs()).toHaveLength(1)
  expect(notice()?.textContent).toContain('Installing Notes…')
})
