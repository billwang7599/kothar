// @vitest-environment jsdom
// A press that swaps a button for a form (Plan card → Edit, → Choose steps) puts the keyboard in the form, and Esc there
// does what its Back does and hands focus back to the button that opened it. Only a press moves focus: a form drawn by
// itself (the agent, a reload) doesn't, and focus the user put elsewhere stays there.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { ExtensionViewer as LateExtensionViewer } from './extension-viewer.tsx'
import type { ChatDetail, ExtensionAction, ExtensionContext, ExtensionHost, ExtensionView } from '@kothar/extension-api'
import { CARD, PLAN_FILE, createPlanExtension } from '../../../extensions/plan/index.ts'
import { NoteView } from './chat/note-view.tsx'
import { noteViewKey } from './state.ts'
import { ConfirmDialog, resetControlsForTests } from './controls.tsx'
import { showInbox } from './inbox-shown.ts'

beforeAll(async () => void (await LateExtensionViewer.late.start()))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const KEY = '2026-12-03T10:00:00.000Z'
const PLAN = {
  goal: 'Add a dark mode switch to Settings',
  files: ['src/settings.tsx'],
  steps: [
    { text: 'Add a theme setting', status: 'todo' },
    { text: 'Draw the switch', status: 'todo' },
  ],
  risks: [],
  tests: 'Add a settings test.',
  status: 'proposed',
  createdAt: KEY,
}

let root: Root
let container: HTMLElement
let composer: HTMLElement
let elsewhere: HTMLInputElement
let plan: ReturnType<typeof createPlanExtension>
// What the card sent and the turn's own Esc (the chat stops a turn on an Esc nothing claimed).
let sent: ExtensionAction[]
let stops: number
const stop = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && !e.defaultPrevented) stops++
}
// In a chat, not on the Inbox, where a window opens.
beforeEach(() => showInbox(false))
beforeEach(() => {
  resetControlsForTests()
  plan = createPlanExtension()
  sent = []
  stops = 0
  composer = document.createElement('div')
  composer.dataset.composer = ''
  composer.append(document.createElement('textarea'))
  elsewhere = document.createElement('input')
  container = document.createElement('div')
  document.body.append(container, composer, elsewhere)
  window.addEventListener('keydown', stop)
  root = createRoot(container)
})
afterEach(async () => {
  // A question left open is answered here, so its closing hands focus back within this test, not the next.
  await act(async () => resetControlsForTests())
  await act(async () => void (await new Promise((done) => setTimeout(done, 0))))
  act(() => root.unmount())
  window.removeEventListener('keydown', stop)
  container.remove()
  composer.remove()
  elsewhere.remove()
})

const host = { chatStorage: () => ({ read: (name: string) => (name === PLAN_FILE ? JSON.stringify(PLAN) : undefined) }), refresh: () => {} } as unknown as ExtensionHost
const chat = { id: 'c', keepsContext: true } as ChatDetail
const context = { host, values: {} } as unknown as ExtensionContext
const card = () => plan.noteViews!.find((v) => v.id === CARD)!

const show = async () => {
  const view: ExtensionView = await card().render(KEY, chat, context)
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
          send={(m) => void ('action' in m && sent.push(m.action as ExtensionAction))}
        />
        <ConfirmDialog />
      </Tooltip.Provider>,
    ),
  )
}
// The core answering what was sent: the extension handles it and the card is drawn again.
const answer = async () => {
  for (const action of sent.splice(0)) await card().onAction!(action, KEY, chat, context)
  await show()
}

const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)
const field = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`)
const frames = () =>
  act(async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((done) => requestAnimationFrame(() => done()))
  })
const esc = (at: Element) => act(() => void at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))

test('Edit by keyboard: the Goal field takes focus, Esc closes the form and focus goes back to Edit, the turn untouched', async () => {
  await show()
  button('Edit')!.focus()
  act(() => button('Edit')!.click())
  await answer()
  await frames()
  expect(document.activeElement).toBe(field('Goal'))
  esc(field('Goal')!)
  expect(sent).toEqual([{ name: 'stopEditing' }])
  await answer()
  await frames()
  expect(field('Goal')).toBeNull()
  expect(document.activeElement).toBe(button('Edit'))
  expect(stops).toBe(0)
})

test('Edit by mouse where the click leaves focus on the page (Safari): the Goal field takes it all the same', async () => {
  await show()
  ;(document.activeElement as HTMLElement | null)?.blur()
  act(() => button('Edit')!.click())
  await answer()
  await frames()
  expect(document.activeElement).toBe(field('Goal'))
  esc(field('Goal')!)
  await answer()
  await frames()
  expect(document.activeElement).toBe(button('Edit'))
})

test('Choose steps: the first step’s switch takes focus, and Esc on it closes the form back to Choose steps', async () => {
  await show()
  button('Choose steps')!.focus()
  act(() => button('Choose steps')!.click())
  await answer()
  await frames()
  expect(document.activeElement).toBe(field('Approve step 1'))
  esc(field('Approve step 1')!)
  expect(sent).toEqual([{ name: 'stopChoosing' }])
  await answer()
  await frames()
  expect(document.activeElement).toBe(button('Choose steps'))
  expect(stops).toBe(0)
})

test('Esc in the edit form with changes asks first, and No keeps the form', async () => {
  await show()
  button('Edit')!.focus()
  act(() => button('Edit')!.click())
  await answer()
  await frames()
  const goal = field('Goal') as HTMLTextAreaElement
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(goal, 'Something else')
    goal.dispatchEvent(new Event('input', { bubbles: true }))
  })
  esc(goal)
  await act(async () => {})
  expect(document.querySelector('[role=alertdialog]')?.textContent).toContain('Discard your changes?')
  expect(sent).toEqual([])
  expect(stops).toBe(0)
})

test('a form drawn without a press (the agent, a reload) doesn’t take focus', async () => {
  await card().onAction!({ name: 'edit' }, KEY, chat, context)
  elsewhere.focus()
  await show()
  await frames()
  expect(document.activeElement).toBe(elsewhere)
  ;(document.activeElement as HTMLElement).blur()
  await show()
  await frames()
  expect(document.activeElement).toBe(document.body)
})

test('once the user has gone on to another field, the form showing leaves focus there', async () => {
  await show()
  button('Edit')!.focus()
  act(() => button('Edit')!.click())
  elsewhere.focus()
  await answer()
  await frames()
  expect(document.activeElement).toBe(elsewhere)
})

// Learned → a rule → Edit, in a panel: the rows above stay as they were, the Rule field is what's new.
const learned = (editing: boolean): ExtensionView => ({
  type: 'stack',
  children: [
    { type: 'list', label: 'Learned', items: [{ key: 'l0', label: 'Run the tests first', action: { name: 'learned-pick', value: 0 }, selected: true }] },
    editing
      ? {
          type: 'form',
          key: 'learned-edit-0',
          fields: [
            { name: 'text', label: 'Rule', value: 'Run the tests first', rows: 2 },
            { name: 'topic', label: 'Topic', value: '' },
          ],
          submit: { label: 'Save', action: 'learned-save' },
          cancel: { label: 'Cancel', action: { name: 'learned-cancel' } },
        }
      : {
          type: 'row',
          children: [
            { type: 'button', label: 'Forget', action: { name: 'learned-delete' } },
            { type: 'button', label: 'Edit', action: { name: 'learned-edit' } },
          ],
        },
    { type: 'list', label: 'More learned', items: [{ key: 'l1', label: 'Use tabs', action: { name: 'learned-pick', value: 1 } }] },
  ],
})
const showPanel = (editing: boolean) =>
  act(() =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <aside>
          <LateExtensionViewer view={learned(editing)} act={(action) => void sent.push(action)} />
        </aside>
      </Tooltip.Provider>,
    ),
  )

test('Learned → Edit: the Rule field takes focus, not the rows; Esc closes it back to Edit', async () => {
  showPanel(false)
  button('Edit')!.focus()
  act(() => button('Edit')!.click())
  showPanel(true)
  await frames()
  expect(document.activeElement).toBe(field('Rule'))
  esc(field('Rule')!)
  expect(sent.at(-1)).toEqual({ name: 'learned-cancel' })
  showPanel(false)
  await frames()
  expect(document.activeElement).toBe(button('Edit'))
  expect(stops).toBe(0)
})

// Processes → Stop: the row's Stop goes as it stops; the row it acted on takes focus, not the page.
const processes = (running: boolean): ExtensionView => ({
  type: 'list',
  label: 'Processes',
  items: [
    {
      key: 'p1',
      label: 'npm run dev',
      action: { name: 'open', value: 'p1' },
      detail: running ? 'Running' : 'Stopped',
      ...(running && { button: { label: 'Stop', action: { name: 'stop', value: 'p1' } } }),
    },
    { key: 'p2', label: 'npm test', action: { name: 'open', value: 'p2' }, button: { label: 'Stop', action: { name: 'stop', value: 'p2' } } },
  ],
})
const showProcesses = (running: boolean) =>
  act(() =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <aside>
          <LateExtensionViewer view={processes(running)} act={(action) => void sent.push(action)} />
        </aside>
      </Tooltip.Provider>,
    ),
  )

test('Processes → Stop by keyboard: the row it stopped takes focus, not the page', async () => {
  showProcesses(true)
  const stopButton = container.querySelector('li')!.querySelectorAll('button')
  const pressed = [...stopButton].find((b) => b.textContent === 'Stop')!
  pressed.focus()
  act(() => pressed.click())
  showProcesses(false)
  await frames()
  expect(document.activeElement?.closest('li')?.textContent).toContain('npm run dev')
  expect(document.activeElement?.hasAttribute('data-row')).toBe(true)
})

// The stopped process moves to another list, so its row is gone and the only Stop left is the other process's.
const moved = (running: boolean): ExtensionView => {
  const [first, second] = (processes(running) as Extract<ExtensionView, { type: 'list' }>).items
  return {
    type: 'stack',
    children: [
      { type: 'list', label: 'Running', items: running ? [first!, second!] : [second!] },
      ...(running ? [] : [{ type: 'list' as const, label: 'Ended', items: [first!] }]),
    ],
  } as ExtensionView
}

test('Processes → Stop where the row leaves its list: focus never lands on another process’s Stop', async () => {
  const draw = (running: boolean) =>
    act(() =>
      root.render(
        <Tooltip.Provider delayDuration={0}>
          <aside tabIndex={-1}>
            <LateExtensionViewer view={moved(running)} act={(action) => void sent.push(action)} />
          </aside>
        </Tooltip.Provider>,
      ),
    )
  draw(true)
  const pressed = button('Stop')!
  pressed.focus()
  act(() => pressed.click())
  draw(false)
  await frames()
  expect(pressed.isConnected).toBe(false)
  expect(button('Stop')).toBeDefined()
  expect(document.activeElement).not.toBe(button('Stop'))
  expect(document.activeElement).not.toBe(document.body)
})

test('Plan → Cancel → Cancel plan: focus lands in the message box, not the page', async () => {
  const cancelled = { ...PLAN, status: 'cancelled' }
  await show()
  button('Cancel')!.focus()
  act(() => button('Cancel')!.click())
  await act(async () => {})
  const ok = [...document.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button')].find((b) => b.textContent === 'Cancel plan')!
  await act(async () => ok.click())
  await act(async () => {})
  // The core cancels it (plan.json says cancelled) and draws the card again.
  expect(sent).toEqual([{ name: 'cancel' }])
  sent.length = 0
  Object.assign(PLAN, cancelled)
  try {
    await show()
    await frames()
    await frames()
    expect(document.activeElement).toBe(composer.querySelector('textarea'))
  } finally {
    Object.assign(PLAN, { status: 'proposed' })
  }
})
