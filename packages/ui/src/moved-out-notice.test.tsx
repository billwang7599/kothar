// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage, ExtensionInfo, WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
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
}

const sent: ClientMessage[] = []
function render({ movedOut, extensions = [], failures = {}, communityExtensions = false, shape = 'callout', covered }: Options) {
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
          restart={{ changes: [{ id: 'notes', name: 'Notes', change: 'start' }], canRestart: true }}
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
  expect(confirmText()).toContain('Install Notes?')
  expect(confirmText()).toContain('From github.com/billwang7599/kothar-notes.')
  expect(confirmText()).toContain('Community extensions are off, so this turns them on too.')
  await answer(false)
  expect(sent).toEqual([])

  await act(async () => button('Install')!.click())
  await answer(true)
  expect(sent).toEqual([{ type: 'movedOut.install', id: 'notes' }])
  expect(notice()?.textContent).toContain('Installing Notes…')
  expect(button('Install')).toBeUndefined()

  render({ movedOut: [NOTES], failures: { 'extension:notes': { error: "Couldn't reach the marketplace: it took too long", count: 1 } } })
  expect(notice()?.textContent).toContain("Couldn't install Notes. The Marketplace took too long to answer. Try again.")
  expect(button('Try again')).toBeTruthy()
})

test('once installed, Settings says to restart and the chat pane leaves it to the restart banner', () => {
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
  expect(confirmText()).toContain('Install 3 extensions?')
  expect(confirmText()).toContain('github.com/billwang7599/kothar-git, github.com/billwang7599/kothar-notes, github.com/billwang7599/kothar-home')
  expect(confirmText()).toContain('They start when Kothar restarts, with everything they had.')
  await answer(false)
  expect(sent).toEqual([])
  await act(async () => button('Install all')!.click())
  await answer(true)
  expect(sent).toEqual([
    { type: 'movedOut.install', id: 'git' },
    { type: 'movedOut.install', id: 'notes' },
    { type: 'movedOut.install', id: 'home' },
  ])
  expect(notice()?.textContent).toContain('Installing Git…')
})
