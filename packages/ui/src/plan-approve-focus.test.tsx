// @vitest-environment jsdom
// Approve on a plan card in the chat: the card turns Approved and the button goes, so focus would fall to the page,
// where the next key goes nowhere. It goes to the message box instead, by keyboard or mouse, unless the user has gone on.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { ExtensionViewer as LateExtensionViewer } from './extension-viewer.tsx'
import type { ChatDetail, ExtensionContext, ExtensionHost, ExtensionView } from '@kothar/extension-api'
import { CARD, PLAN_FILE, createPlanExtension } from '../../../extensions/plan/index.ts'
import { NoteView } from './chat/note-view.tsx'
import { noteViewKey } from './state.ts'
import { showInbox } from './inbox-shown.ts'

beforeAll(async () => void (await LateExtensionViewer.late.start()))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let composer: HTMLElement
let elsewhere: HTMLInputElement
// In a chat, not on the Inbox, where a window opens.
beforeEach(() => showInbox(false))
beforeEach(() => {
  composer = document.createElement('div')
  composer.dataset.composer = ''
  composer.append(document.createElement('textarea'))
  elsewhere = document.createElement('input')
  container = document.createElement('div')
  document.body.append(container, composer, elsewhere)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  composer.remove()
  elsewhere.remove()
})

const KEY = '2026-12-03T10:00:00.000Z'
const plan = (status: 'proposed' | 'approved') => ({
  goal: 'Add a dark mode switch to Settings',
  files: ['src/settings.tsx'],
  steps: [{ text: 'Add a theme setting', status: 'todo' }],
  risks: [],
  tests: 'Add a settings test.',
  status,
  createdAt: KEY,
})

async function cardOf(stored: object): Promise<ExtensionView> {
  const host = { chatStorage: () => ({ read: (name: string) => (name === PLAN_FILE ? JSON.stringify(stored) : undefined) }) } as unknown as ExtensionHost
  const chat = { id: 'c', keepsContext: true } as ChatDetail
  const card = createPlanExtension().noteViews!.find((v) => v.id === CARD)!
  return card.render(KEY, chat, { host, values: {} } as unknown as ExtensionContext)
}

const show = (view: ExtensionView) =>
  act(() =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <NoteView
          chatId="c"
          extension="plan"
          view={{ id: CARD, key: KEY }}
          text="Plan: Add a dark mode switch to Settings"
          offered={[{ extension: 'plan', id: CARD }]}
          views={{ [noteViewKey('c', 'plan', CARD, KEY)]: { view } }}
          connected
          send={() => {}}
        />
      </Tooltip.Provider>,
    ),
  )

const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)
const box = () => composer.querySelector('textarea')
// A few frames for the hand-over to look, as the browser draws them.
const frames = () =>
  act(async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((done) => requestAnimationFrame(() => done()))
  })

test('Approve by keyboard: the card turns Approved and the message box takes focus, not the page', async () => {
  await show(await cardOf(plan('proposed')))
  button('Approve')!.focus()
  act(() => button('Approve')!.click())
  await show(await cardOf(plan('approved')))
  expect(button('Approve')).toBeUndefined()
  await frames()
  expect(document.activeElement).toBe(box())
})

test('Approve by mouse where a click leaves focus on the page (Safari): the message box takes it all the same', async () => {
  await show(await cardOf(plan('proposed')))
  ;(document.activeElement as HTMLElement | null)?.blur()
  act(() => button('Approve')!.click())
  await show(await cardOf(plan('approved')))
  await frames()
  expect(document.activeElement).toBe(box())
})

test('once the user has gone on to another field, the card turning Approved leaves focus there', async () => {
  await show(await cardOf(plan('proposed')))
  button('Approve')!.focus()
  act(() => button('Approve')!.click())
  elsewhere.focus()
  await show(await cardOf(plan('approved')))
  await frames()
  expect(document.activeElement).toBe(elsewhere)
})

test('a button the new view keeps keeps focus', async () => {
  await show(await cardOf(plan('proposed')))
  button('Approve')!.focus()
  act(() => button('Approve')!.click())
  // The core hasn't answered yet: the same card, the same button.
  await show(await cardOf(plan('proposed')))
  await frames()
  expect(document.activeElement).toBe(button('Approve'))
})

test('a card drawn again with the same buttons (a failed click, its reason under them) puts focus back on the button', async () => {
  const waiting = await cardOf(plan('proposed'))
  await show(waiting)
  button('Approve')!.focus()
  const pressed = button('Approve')!
  act(() => pressed.click())
  if (waiting.type !== 'stack') throw new Error('The card is a stack')
  const choices = waiting.children.at(-1)!
  const error: ExtensionView = { type: 'text', text: 'The chat moved on', tone: 'error', small: true }
  await show({ ...waiting, children: [...waiting.children.slice(0, -1), { type: 'stack', children: [choices, error] }] })
  // Drawn again in a new place, it's a new button: the old one is gone.
  expect(pressed.isConnected).toBe(false)
  await frames()
  expect(document.activeElement).toBe(button('Approve'))
})

// Counts the frames the page asks for; the test's own waits go to the browser past the count.
function countFrames() {
  const ask = window.requestAnimationFrame
  const counted = { n: 0 }
  window.requestAnimationFrame = (cb) => {
    counted.n++
    return ask(cb)
  }
  const wait = () =>
    act(async () => {
      for (let i = 0; i < 3; i++) await new Promise<void>((done) => ask(() => done()))
    })
  return Object.assign(counted, { wait, done: () => void (window.requestAnimationFrame = ask) })
}

test('a button that stays: nothing keeps asking for frames after the press', async () => {
  await show(await cardOf(plan('proposed')))
  button('Approve')!.focus()
  act(() => button('Approve')!.click())
  await show(await cardOf(plan('proposed')))
  await frames()
  const counted = countFrames()
  try {
    await counted.wait()
    await counted.wait()
    expect(counted.n).toBe(0)
  } finally {
    counted.done()
  }
  expect(document.activeElement).toBe(button('Approve'))
})

test('two presses leave one watch: a change on the page wakes it once', async () => {
  await show(await cardOf(plan('proposed')))
  button('Approve')!.focus()
  act(() => button('Approve')!.click())
  act(() => button('Approve')!.click())
  await frames()
  const counted = countFrames()
  const change = document.createElement('div')
  try {
    document.body.append(change)
    await counted.wait()
    expect(counted.n).toBe(1)
  } finally {
    counted.done()
    change.remove()
  }
})

// Chrome drops focus to the page as the card goes inert while it waits; a test page doesn't, so the tests drop it.
const dropFocus = () => (document.activeElement as HTMLElement | null)?.blur()

test('a button the answer keeps takes focus back once the card takes input again (Chrome dropped it as the card waited)', async () => {
  await show(await cardOf(plan('proposed')))
  button('Approve')!.focus()
  act(() => button('Approve')!.click())
  expect(container.querySelector('[data-note-view]')!.hasAttribute('inert')).toBe(true)
  dropFocus()
  await frames()
  // Still waiting: nothing takes focus yet.
  expect(document.activeElement).toBe(document.body)
  await show(await cardOf(plan('proposed')))
  expect(container.querySelector('[data-note-view]')!.hasAttribute('inert')).toBe(false)
  await frames()
  expect(document.activeElement).toBe(button('Approve'))
})

test('a popup over the card when it takes input again: the button leaves focus alone', async () => {
  await show(await cardOf(plan('proposed')))
  button('Approve')!.focus()
  act(() => button('Approve')!.click())
  dropFocus()
  const popup = document.createElement('div')
  popup.setAttribute('role', 'dialog')
  popup.dataset.state = 'open'
  try {
    document.body.append(popup)
    await show(await cardOf(plan('proposed')))
    await frames()
    expect(document.activeElement).toBe(document.body)
  } finally {
    popup.remove()
  }
})

test('once another chat is open, the card taking input again leaves focus alone', async () => {
  await show(await cardOf(plan('proposed')))
  button('Approve')!.focus()
  act(() => button('Approve')!.click())
  dropFocus()
  composer.replaceChildren(document.createElement('textarea'))
  await show(await cardOf(plan('proposed')))
  await frames()
  expect(document.activeElement).toBe(document.body)
})
