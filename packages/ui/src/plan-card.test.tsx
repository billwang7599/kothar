// @vitest-environment jsdom
// The Plan extension's card in the chat, drawn by the real extension: the plan in full, with its choices under it.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ChatDetail, ExtensionContext, ExtensionHost, ExtensionView } from '@kothar/extension-api'
import type { ClientMessage } from '@kothar/core/shared'
import { CARD, PLAN_FILE, SHOW_PLAN, WAIT_TEXT, createPlanExtension } from '../../../extensions/plan/index.ts'
import { Waits } from './chat/above-composer.tsx'
import { NoteView } from './chat/note-view.tsx'
import { noteViewKey, type ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const KEY = '2026-12-03T10:00:00.000Z'
const plan = (status: 'proposed' | 'approved') => ({
  goal: 'Add a dark mode switch to Settings',
  files: ['src/settings.tsx'],
  steps: [
    { text: 'Add a theme setting', status: status === 'approved' ? 'done' : 'todo' },
    { text: 'Draw the switch', status: 'todo' },
  ],
  risks: ['Flash of the light theme on start'],
  tests: 'Add a settings test.',
  status,
  createdAt: KEY,
})

// The card as the extension draws it, for a chat whose plan.json holds `stored`.
async function cardOf(stored: object): Promise<ExtensionView> {
  const host = { chatStorage: () => ({ read: (name: string) => (name === PLAN_FILE ? JSON.stringify(stored) : undefined) }) } as unknown as ExtensionHost
  const chat = { id: 'c', keepsContext: true } as ChatDetail
  const card = createPlanExtension().noteViews!.find((v) => v.id === CARD)!
  return card.render(KEY, chat, { host, values: {} } as unknown as ExtensionContext)
}

const show = (view: ExtensionView, sent: ClientMessage[]) =>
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
          send={(m) => sent.push(m)}
        />
      </Tooltip.Provider>,
    ),
  )

const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)

test('a waiting plan shows in full in the chat, with Approve, Edit, Choose steps and Cancel under it', async () => {
  const sent: ClientMessage[] = []
  show(await cardOf(plan('proposed')), sent)
  const text = container.textContent!
  for (const part of ['Waiting for you', 'Add a dark mode switch to Settings', 'Add a theme setting', 'Draw the switch', 'src/settings.tsx', 'Flash of the light theme', 'Add a settings test.']) {
    expect(text).toContain(part)
  }
  const labels = [...container.querySelectorAll('button')].map((b) => b.textContent)
  expect(labels.slice(-4)).toEqual(['Approve', 'Edit', 'Choose steps', 'Cancel'])
  // Under the plan: the last step comes before Approve.
  const lastStep = [...container.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent?.includes('Draw the switch'))!
  expect(lastStep.compareDocumentPosition(button('Approve')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  act(() => button('Approve')!.click())
  expect(sent.at(-1)).toEqual({ type: 'extension.noteView.action', chatId: 'c', extension: 'plan', noteView: CARD, key: KEY, action: { name: 'approve' } })
})

test('an approved plan’s card keeps its status and steps, without the choices', async () => {
  show(await cardOf(plan('approved')), [])
  expect(container.textContent).toContain('Approved')
  expect(container.textContent).toContain('Draw the switch')
  expect(button('Approve')).toBeUndefined()
  expect(button('Open plan')).toBeDefined()
})

test('the bar above the message box only says Plan ready, with one Show plan button that goes to the card', () => {
  const sent: ClientMessage[] = []
  const chat = { id: 'c', name: 'Space' } as ChatView
  act(() =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <Waits chat={chat} waits={[{ chat, wait: { extension: 'plan', text: WAIT_TEXT, buttons: [SHOW_PLAN] } }]} connected send={(m) => sent.push(m)} />
      </Tooltip.Provider>,
    ),
  )
  const bar = container.querySelector('[aria-label="Waiting for you"] li')!
  expect(bar.querySelector('span')!.textContent).toBe('Plan ready')
  expect([...bar.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Show plan'])
  expect(bar.textContent).not.toMatch(/Approve|Cancel|step/)
  act(() => button('Show plan')!.click())
  expect(sent).toEqual([{ type: 'extension.wait.answer', chatId: 'c', extension: 'plan', button: 'show' }])
})
