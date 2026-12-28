// @vitest-environment jsdom
// Editing a queued message in place (queued-messages.tsx): Edit opens the box and holds the queue, Enter
// saves and Esc cancels with focus back on Edit, and a message that leaves the queue meanwhile keeps what was typed.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, QueuedMessage } from '@kothar/core/shared'
import { until } from '@kothar/core/test-wait'
import { QUEUE_EDIT_WORDS as ROW_WORDS, queueEdits, QueuedMessages } from './chat/queued-messages.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  queueEdits.clear()
  localStorage.clear()
  sessionStorage.clear()
})

const viewOf = (chat: Partial<ChatView>): ChatView => ({
  id: 'c1',
  name: 'demo',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'running',
  items: [],
  draft: '',
  queue: [],
  ...chat,
})

const file = { name: 'two.txt', path: '/x/two.txt', mimeType: 'text/plain', size: 2 }
const QUEUE: QueuedMessage[] = [
  { id: 'q1', text: 'one', byUser: true },
  { id: 'q0', text: '> an earlier reply\n\nwhy this?', byUser: true },
  { id: 'q2', text: 'two', byUser: true, attachments: [file] },
  { id: 'r1', text: 'done', report: { name: 'Helper', chatId: 'w1' } as QueuedMessage['report'] },
]

/** Draws the queue as the window would, and redraws it with what the core says next (draw). */
function renderQueue(chat: Partial<ChatView> = {}) {
  const sent: ClientMessage[] = []
  const send = (m: ClientMessage) => void sent.push(m)
  // Keyed by chat, as the window draws it (main.tsx OpenChat): another chat's id leaves this one.
  const draw = (next: Partial<ChatView>, connected = true) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <MotionConfig transition={{ duration: 0 }}>
            <Tooltip.Provider>
              <QueuedMessages key={next.id ?? 'c1'} chat={viewOf(next)} connected={connected} send={send} />
            </Tooltip.Provider>
          </MotionConfig>
        </LazyMotion>,
      ),
    )
  draw({ queue: QUEUE, ...chat })
  return { sent, draw }
}

const box = () => container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit message"]')
const editButton = (id: string) => container.querySelector<HTMLButtonElement>(`[data-queued-edit="${id}"]`)
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)!

function type(text: string) {
  const area = box()!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text)
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
// The box shows once React has drawn it.
const opened = () =>
  until(
    async () => {
      await act(async () => {})
      return box() !== null
    },
    { what: 'the editor to load' },
  )

// A row that leaves folds away first: React handles what that animation sets between checks.
const closed = () =>
  until(
    async () => {
      await act(async () => {})
      return box() === null
    },
    { what: 'the box to close' },
  )
const key = (k: string) => act(() => void box()!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))

test('only the user’s own queued messages have Edit; a report doesn’t', async () => {
  renderQueue()
  expect(editButton('q1')).not.toBeNull()
  expect(editButton('q2')).not.toBeNull()
  expect(editButton('r1')).toBeNull()
  expect(container.querySelectorAll('button[aria-label="Edit queued message"]')).toHaveLength(3)
})

// On a 320 px screen "Steering in at the next step:" took the row, and none of the message showed.
test('on a phone, what a row says before the message has a line of its own', () => {
  renderQueue({ queue: [{ id: 's1', text: 'use y', steering: true }, { id: 'r1', text: 'done', report: { name: 'Helper', chatId: 'w1' } as QueuedMessage['report'] }, { id: 'e1', text: 'mine', byUser: true, editing: true }] })
  const labels = [...container.querySelectorAll('li [dir="auto"]')].map((text) => text.previousElementSibling!)
  expect(labels.map((el) => el.textContent)).toEqual(['Steering in at the next step:', 'Subagent Helper reported:', ROW_WORDS.others])
  for (const el of labels) {
    expect(el.className).toMatch(/max-\[480px\]:w-full/)
    expect(el.parentElement!.className).toMatch(/max-\[480px\]:flex-wrap/)
  }
})

test('Edit opens the box in place with its text and files, and holds the queue', async () => {
  const { sent } = renderQueue()
  act(() => editButton('q2')!.click())
  await opened()
  expect(sent).toEqual([{ type: 'chat.editQueued', chatId: 'c1', id: 'q2', hold: true }])
  expect(box()!.value).toBe('two')
  expect(document.activeElement).toBe(box())
  // Its file still shows above the box, and the box says the queue waits.
  expect(box()!.closest('li')!.textContent).toContain('two.txt')
  expect(container.textContent).toContain(ROW_WORDS.note)
  // The other rows stay in their places, and can't open a second box meanwhile.
  const rows = [...container.querySelectorAll('li')].map((li) => (li.querySelector('textarea') ? 'box' : li.textContent))
  expect(rows).toHaveLength(5)
  expect(rows[0]).toMatch(/^one/)
  expect(rows[1]).toMatch(/why this\?/)
  expect(rows[2]).toBe('box')
  expect(rows[3]).toMatch(/Helper reported:done/)
  expect(editButton('q1')!.disabled).toBe(true)
})

test('Enter saves; the box closes once the core says it landed, and focus goes back to Edit', async () => {
  const { sent, draw } = renderQueue()
  act(() => editButton('q1')!.click())
  await opened()
  type('one, better')
  key('Enter')
  expect(sent.at(-1)).toEqual({ type: 'chat.editQueued', chatId: 'c1', id: 'q1', text: 'one, better' })
  // Still open until the answer comes.
  expect(box()).not.toBeNull()
  const saved = QUEUE.map((q) => (q.id === 'q1' ? { ...q, text: 'one, better' } : q))
  draw({ queue: saved, queueEdited: { id: 'q1', nonce: 1 } })
  expect(box()).toBeNull()
  expect(container.textContent).toContain('one, better')
  expect(document.activeElement).toBe(editButton('q1'))
})

test('Esc cancels: the hold lets go, nothing is saved, and focus goes back to Edit', async () => {
  const { sent } = renderQueue()
  act(() => editButton('q1')!.click())
  await opened()
  type('half-typed')
  key('Escape')
  await act(async () => {})
  expect(sent.at(-1)).toEqual({ type: 'chat.editQueued', chatId: 'c1', id: 'q1' })
  expect(sent.some((m) => m.type === 'chat.editQueued' && m.text !== undefined)).toBe(false)
  expect(box()).toBeNull()
  expect(document.activeElement).toBe(editButton('q1'))
})

test('emptying the text can’t save a message without files (× is how to drop it), but can one with files', async () => {
  renderQueue()
  act(() => editButton('q1')!.click())
  await opened()
  type('   ')
  expect(button('Save').disabled).toBe(true)
  key('Escape')
  act(() => editButton('q2')!.click())
  await opened()
  type('')
  expect(button('Save').disabled).toBe(false)
})

test('the turn ending mid-edit changes nothing in the box: it stays open with what was typed', async () => {
  const { draw } = renderQueue()
  act(() => editButton('q1')!.click())
  await opened()
  type('still typing')
  // The core holds it: the turn ends, the queue stays.
  const held = QUEUE.map((q) => (q.id === 'q1' ? { ...q, editing: true as const } : q))
  draw({ status: 'idle', queue: held })
  expect(box()!.value).toBe('still typing')
  expect(container.textContent).toContain(ROW_WORDS.waits)
})

test('sent or removed elsewhere before Save: the box keeps the text, says so, and offers Send as new', async () => {
  const { sent, draw } = renderQueue()
  act(() => editButton('q1')!.click())
  await opened()
  type('my new words')
  draw({ queue: QUEUE.filter((q) => q.id !== 'q1') })
  expect(box()!.value).toBe('my new words')
  expect(container.textContent).toContain(ROW_WORDS.gone)
  act(() => button('Send as new').click())
  expect(sent.at(-1)).toEqual({ type: 'chat.send', chatId: 'c1', text: 'my new words', draft: true })
  // Its row leaves (once its fold away ends).
  await closed()
})

test('a save the core refuses (already sent) keeps the saved text and says so', async () => {
  const { draw } = renderQueue()
  act(() => editButton('q1')!.click())
  await opened()
  type('saved too late')
  key('Enter')
  draw({ queue: QUEUE.filter((q) => q.id !== 'q1'), queueEdited: { id: 'q1', error: 'That message was already sent or removed', nonce: 1 } })
  expect(box()!.value).toBe('saved too late')
  expect(container.textContent).toContain(ROW_WORDS.gone)
  expect(button('Send as new').disabled).toBe(false)
})

test('a save that lands and is sent at once (an idle chat) closes the box without a false alarm', async () => {
  const { draw } = renderQueue({ status: 'idle' })
  act(() => editButton('q1')!.click())
  await opened()
  type('go now')
  key('Enter')
  // The queue is sent before the window hears the answer.
  draw({ status: 'running', queue: [] })
  expect(container.textContent).not.toContain(ROW_WORDS.gone)
  draw({ status: 'running', queue: [], queueEdited: { id: 'q1', nonce: 1 } })
  expect(container.textContent).not.toContain(ROW_WORDS.gone)
  await closed()
})

test('one held by another window (or before a restart) says so, and Edit here picks it up', async () => {
  const { sent } = renderQueue({ status: 'idle', queue: QUEUE.map((q) => (q.id === 'q2' ? { ...q, editing: true as const } : q)) })
  expect(container.textContent).toContain(ROW_WORDS.others)
  expect(container.textContent).toContain(ROW_WORDS.waits)
  act(() => editButton('q2')!.click())
  await opened()
  expect(sent).toEqual([{ type: 'chat.editQueued', chatId: 'c1', id: 'q2', hold: true }])
  expect(box()!.value).toBe('two')
})

test('a quote it starts with comes into the box as it was, and Cancel keeps the message exactly as it was', async () => {
  const { sent } = renderQueue()
  act(() => editButton('q0')!.click())
  await opened()
  expect(box()!.value).toBe('> an earlier reply\n\nwhy this?')
  type('> an earlier reply\n\nwhy not?')
  key('Escape')
  expect(sent.filter((m) => m.type === 'chat.editQueued')).toEqual([
    { type: 'chat.editQueued', chatId: 'c1', id: 'q0', hold: true },
    { type: 'chat.editQueued', chatId: 'c1', id: 'q0' },
  ])
})

test('keyboard only: Tab reaches Edit, Enter opens it, Shift+Enter is a new line, Enter saves', async () => {
  const { sent } = renderQueue()
  editButton('q1')!.focus()
  expect(document.activeElement).toBe(editButton('q1'))
  // A button's Enter is its click.
  act(() => editButton('q1')!.click())
  await opened()
  expect(document.activeElement).toBe(box())
  act(() => void box()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })))
  expect(sent.some((m) => m.type === 'chat.editQueued' && m.text !== undefined)).toBe(false)
  type('one\nand more')
  key('Enter')
  expect(sent.at(-1)).toEqual({ type: 'chat.editQueued', chatId: 'c1', id: 'q1', text: 'one\nand more' })
  // The box holds the row's place (its Edit is back once the save lands).
  expect(editButton('q1')).toBeNull()
})

const heldQueue = QUEUE.map((q) => (q.id === 'q1' ? { ...q, editing: true as const } : q))

test('another chat opened mid-edit keeps the hold, and coming back finds the box as it was left', async () => {
  const { sent, draw } = renderQueue()
  act(() => editButton('q1')!.click())
  await opened()
  type('half a thought')
  draw({ id: 'c2', queue: [{ id: 'x1', text: 'elsewhere', byUser: true }] })
  expect(box()).toBeNull()
  // The other chat's queue is its own: nothing of the edit shows there, and its messages can be edited.
  expect(editButton('x1')!.disabled).toBe(false)
  draw({ status: 'idle', queue: heldQueue })
  expect(box()!.value).toBe('half a thought')
  expect(container.textContent).toContain(ROW_WORDS.note)
  // Leaving and coming back said nothing to the core: it held the queue all along.
  expect(sent).toEqual([{ type: 'chat.editQueued', chatId: 'c1', id: 'q1', hold: true }])
  key('Enter')
  expect(sent.at(-1)).toEqual({ type: 'chat.editQueued', chatId: 'c1', id: 'q1', text: 'half a thought' })
})

test('sent or removed while another chat was open: coming back shows what was typed, with Send as new', async () => {
  const { sent, draw } = renderQueue()
  act(() => editButton('q2')!.click())
  await opened()
  type('typed before leaving')
  draw({ id: 'c2' })
  draw({ queue: [] })
  expect(box()!.value).toBe('typed before leaving')
  expect(container.textContent).toContain(ROW_WORDS.gone)
  // Nothing is queued, so no line says when it sends; nor its file, which Send as new doesn't take along.
  expect(container.textContent).not.toContain('Sends when')
  expect(container.textContent).not.toContain('two.txt')
  act(() => button('Send as new').click())
  expect(sent.at(-1)).toEqual({ type: 'chat.send', chatId: 'c1', text: 'typed before leaving', draft: true })
  // Dealt with: it isn't there the next time.
  draw({ id: 'c2' })
  draw({ queue: QUEUE })
  expect(box()).toBeNull()
})

test('cancelled, or saved while another chat was open: coming back shows the queue, no box', async () => {
  const { draw } = renderQueue()
  act(() => editButton('q1')!.click())
  await opened()
  type('never mind')
  key('Escape')
  draw({ id: 'c2' })
  draw({ queue: QUEUE })
  expect(box()).toBeNull()
  act(() => editButton('q1')!.click())
  await opened()
  type('one, better')
  key('Enter')
  draw({ id: 'c2' })
  draw({ queue: QUEUE.map((q) => (q.id === 'q1' ? { ...q, text: 'one, better' } : q)), queueEdited: { id: 'q1', nonce: 1 } })
  expect(box()).toBeNull()
  expect(container.textContent).toContain('one, better')
})

test('the connection drops before a save is answered: the box keeps the text, and goes by the queue once it is back', async () => {
  const { sent, draw } = renderQueue({ queue: heldQueue })
  act(() => editButton('q1')!.click())
  await opened()
  type('one, better')
  key('Enter')
  draw({ queue: heldQueue }, false)
  expect(box()!.value).toBe('one, better')
  expect(button('Save').disabled).toBe(true)
  // Back, and the save never reached Kothar: it can be saved again.
  draw({ queue: heldQueue })
  expect(button('Save').disabled).toBe(false)
  key('Enter')
  expect(sent.filter((m) => m.type === 'chat.editQueued' && m.text === 'one, better')).toHaveLength(2)
  // Dropped again, but this one had landed.
  draw({ queue: heldQueue }, false)
  draw({ queue: QUEUE.map((q) => (q.id === 'q1' ? { ...q, text: 'one, better' } : q)) })
  expect(box()).toBeNull()
})

const STEER: QueuedMessage = { id: 's1', text: 'use x', byUser: true, steering: true, takeBack: true, attachments: [file] }
const taking = { ...STEER, editing: true as const, resteer: true as const }
const { steering: _, takeBack: __, ...back } = taking

test('the pencil: on steered and queued rows alike, named by kind, its room kept; none where the engine can’t give it back', () => {
  renderQueue({ queue: [STEER, QUEUE[0]!, { id: 's2', text: 'with codex', byUser: true, steering: true }, { ...STEER, id: 's3', byUser: undefined }] })
  expect(editButton('s1')!.getAttribute('aria-label')).toBe('Edit steered message')
  expect(editButton('q1')!.getAttribute('aria-label')).toBe('Edit queued message')
  for (const id of ['s1', 'q1']) {
    const pencil = editButton(id)!
    expect(pencil.querySelector('svg')).not.toBeNull()
    for (const name of ['opacity-0', 'group-hover/row:opacity-100', 'group-has-[:focus-visible]/row:opacity-100', '[@media(hover:none)]:opacity-100']) expect(pencil.classList).toContain(name)
    expect(pencil.closest('.group\\/row')).not.toBeNull()
  }
  expect(editButton('s2')).toBeNull()
  expect(container.textContent).toContain("With the engine, can't be taken back")
  expect(editButton('s3')).toBeNull()
})

test('a steered message opens at once, but saves only once the engine gave it back; then it closes as it goes in again', async () => {
  const { sent, draw } = renderQueue({ queue: [STEER] })
  act(() => editButton('s1')!.click())
  await opened()
  expect(sent).toEqual([{ type: 'chat.editQueued', chatId: 'c1', id: 's1', hold: true }])
  draw({ queue: [taking] })
  expect(container.textContent).toContain(ROW_WORDS.taking)
  expect(box()!.closest('li')!.textContent).toContain('two.txt')
  type('use y')
  expect(button('Save').disabled).toBe(true)
  key('Enter')
  expect(sent).toHaveLength(1)
  draw({ queue: [back] })
  expect(container.textContent).toContain(ROW_WORDS.steer)
  // Nothing else is queued, so no line speaks of the queue.
  expect(container.textContent).not.toContain(ROW_WORDS.waits)
  expect(container.textContent).not.toContain('Sends when')
  key('Enter')
  expect(sent.at(-1)).toEqual({ type: 'chat.editQueued', chatId: 'c1', id: 's1', text: 'use y' })
  draw({ queue: [{ ...STEER, text: 'use y' }], queueEdited: { id: 's1', nonce: 1 } })
  expect(box()).toBeNull()
  expect(container.textContent).toContain('Steering in at the next step:')
  expect(document.activeElement).toBe(editButton('s1'))
})

test('Esc puts a steered message back, and the turn ending mid-edit says the queue waits', async () => {
  const { sent, draw } = renderQueue({ queue: [STEER] })
  act(() => editButton('s1')!.click())
  await opened()
  draw({ queue: [back] })
  type('half')
  draw({ status: 'idle', queue: [{ id: 's1', text: 'use x', byUser: true, editing: true }] })
  expect(box()!.value).toBe('half')
  expect(container.textContent).toContain(ROW_WORDS.note)
  key('Escape')
  expect(sent.at(-1)).toEqual({ type: 'chat.editQueued', chatId: 'c1', id: 's1' })
  expect(box()).toBeNull()
})

test('the engine took it in first: the box keeps the words, says so and sends them as new, once', async () => {
  const { sent, draw } = renderQueue({ queue: [STEER] })
  act(() => editButton('s1')!.click())
  await opened()
  draw({ queue: [taking] })
  type('use y')
  draw({ queue: [] })
  expect(box()!.value).toBe('use y')
  expect(container.textContent).toContain(ROW_WORDS.gone)
  act(() => button('Send as new').click())
  expect(sent.filter((m) => m.type === 'chat.send')).toEqual([{ type: 'chat.send', chatId: 'c1', text: 'use y', draft: true }])
  await closed()
})

test('the connection drops before the take-back got through: Save asks for it again first', async () => {
  const { sent, draw } = renderQueue({ queue: [STEER] })
  act(() => editButton('s1')!.click())
  await opened()
  type('use y')
  draw({ queue: [STEER] }, false)
  expect(button('Save').disabled).toBe(true)
  draw({ queue: [STEER] })
  key('Enter')
  expect(sent.at(-1)).toEqual({ type: 'chat.editQueued', chatId: 'c1', id: 's1', hold: true })
  expect(box()!.value).toBe('use y')
  draw({ queue: [back] })
  key('Enter')
  expect(sent.at(-1)).toEqual({ type: 'chat.editQueued', chatId: 'c1', id: 's1', text: 'use y' })
})

test('a save whose answer was lost, and that the agent has since read, is never offered to send again', async () => {
  const { draw } = renderQueue({ queue: [back] })
  act(() => editButton('s1')!.click())
  await opened()
  type('use y')
  key('Enter')
  draw({ queue: [back] }, false)
  draw({ queue: [], entries: [{ at: '2026-01-01T00:00:00.000Z', type: 'user.message', text: 'use y', midTurn: true }] })
  expect(container.textContent).not.toContain(ROW_WORDS.gone)
  await closed()
})

test('after a reload the box is open again with what was typed', async () => {
  const { draw } = renderQueue({ queue: [STEER] })
  act(() => editButton('s1')!.click())
  await opened()
  type('use y instead')
  draw({ id: 'c2' })
  // A fresh load of the window's code reads what the last one kept.
  vi.resetModules()
  const reloaded = await import('./chat/queued-messages.tsx')
  expect(reloaded.queueEdits.get('c1')).toMatchObject({ id: 's1', original: 'use x', typed: 'use y instead' })
})

test('after the app quit mid-edit, the row’s pencil always shows and opens what was typed; closed, it’s forgotten', async () => {
  const { draw } = renderQueue({ queue: [STEER] })
  act(() => editButton('s1')!.click())
  await opened()
  type('use y instead')
  // A quit takes the window's own memory; the core kept the message held.
  draw({ id: 'c2' })
  queueEdits.clear()
  sessionStorage.clear()
  draw({ status: 'idle', queue: [{ id: 's1', text: 'use x', byUser: true, editing: true }] })
  expect(editButton('s1')!.classList).not.toContain('opacity-0')
  act(() => editButton('s1')!.click())
  await opened()
  expect(box()!.value).toBe('use y instead')
  key('Escape')
  expect(localStorage).toHaveLength(0)
})
