// @vitest-environment jsdom
// Answering an approval card hands focus on (U-01): to the next card waiting in the chat, else the message box; in
// the Inbox, to the next row. Never when another window answered, or when the user has put focus somewhere else.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Dialog, Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { PermissionPrompt } from './permission.tsx'
import { QuestionCard } from './question.tsx'
import type { ChatView, Item, Permission } from '../state.ts'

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
})

const chat: ChatView = {
  id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false,
  createdAt: '2026-01-01T00:00:00.000Z', status: 'waiting', items: [], draft: '', queue: [],
}
const ask = (requestId: string): Permission => ({ requestId, name: 'Bash', toolKind: 'shell', summary: 'ls', command: 'ls', input: {}, outcome: 'pending' })

/** A chat pane with the cards still waiting, an outside button, and the message box. */
function pane(waiting: string[]) {
  act(() =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <button type="button" data-outside>
          Sidebar
        </button>
        <div data-chat-pane>
          {waiting.map((id) => (
            <PermissionPrompt key={id} permission={ask(id)} chat={chat} connected send={() => {}} />
          ))}
          <div data-composer>
            <textarea aria-label="Message" />
          </div>
        </div>
      </Tooltip.Provider>,
    ),
  )
}

const approve = (id: string) => host.querySelector<HTMLButtonElement>(`[data-request="${id}"] [data-card-focus]`)!
const box = () => host.querySelector('textarea')!
// The answer's redraw, then the hand-on that waits for it.
const redraw = async (waiting: string[]) => {
  pane(waiting)
  await act(async () => {})
}

test('Approve by keyboard lands on the next waiting card, then on the message box', async () => {
  pane(['r1', 'r2'])
  approve('r1').focus()
  act(() => approve('r1').click())
  await redraw(['r2'])
  expect(document.activeElement).toBe(approve('r2'))
  act(() => approve('r2').click())
  await redraw([])
  expect(document.activeElement).toBe(box())
})

const key = (type: 'keydown' | 'keyup', key: string, repeat = false) => {
  const e = new KeyboardEvent(type, { key, repeat, bubbles: true, cancelable: true })
  act(() => void document.activeElement!.dispatchEvent(e))
  return e.defaultPrevented
}

// A held Enter presses whatever has focus again and again, and a double press lands its second one on the next card.
test("the key that answered a card can't answer the next one unread", async () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  pane(['r1', 'r2'])
  approve('r1').focus()
  act(() => approve('r1').click())
  await redraw(['r2'])
  expect(document.activeElement).toBe(approve('r2'))
  // A quick second press, Enter or Space (which presses as it comes up).
  expect(key('keydown', 'Enter')).toBe(true)
  expect(key('keydown', ' ')).toBe(true)
  // Tab still works meanwhile.
  expect(key('keydown', 'Tab')).toBe(false)
  // Still held long after: ignored until it's let go.
  clock.mockReturnValue(now + 5000)
  expect(key('keyup', ' ')).toBe(true)
  expect(key('keydown', 'Enter', true)).toBe(true)
  expect(key('keyup', 'Enter')).toBe(true)
  // A fresh press answers.
  expect(key('keydown', 'Enter')).toBe(false)
  clock.mockRestore()
})

test("the key that answered the last card can't send a draft waiting in the message box", async () => {
  pane(['r1'])
  box().value = 'half a thought'
  approve('r1').focus()
  act(() => approve('r1').click())
  await redraw([])
  expect(document.activeElement).toBe(box())
  expect(key('keydown', 'Enter')).toBe(true)
  expect(key('keydown', ' ')).toBe(false)
})

test('a late ask that takes focus is guarded the same way', async () => {
  pane(['r1'])
  approve('r1').focus()
  act(() => approve('r1').click())
  await redraw([])
  await redraw(['r2'])
  expect(document.activeElement).toBe(approve('r2'))
  expect(key('keydown', 'Enter')).toBe(true)
})

// An engine that asks one thing at a time sends its next ask only once this one's answered: it arrives a moment after
// focus went to the message box.
test('the next ask, arriving just after the hand-on, takes focus from the message box', async () => {
  pane(['r1'])
  approve('r1').focus()
  act(() => approve('r1').click())
  await redraw([])
  expect(document.activeElement).toBe(box())
  await redraw(['r2'])
  expect(document.activeElement).toBe(approve('r2'))
})

test('a late ask leaves the message box alone once the user typed, or after a moment', async () => {
  pane(['r1'])
  approve('r1').focus()
  act(() => approve('r1').click())
  await redraw([])
  box().value = 'n'
  await redraw(['r2'])
  expect(document.activeElement).toBe(box())

  approve('r2').focus()
  act(() => approve('r2').click())
  await redraw([])
  expect(document.activeElement).toBe(box())
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now + 5000)
  await redraw(['r3'])
  vi.restoreAllMocks()
  expect(document.activeElement).toBe(box())
})

test('a click that left focus on the page (WebKit) still hands it on', async () => {
  pane(['r1'])
  act(() => approve('r1').click())
  expect(document.activeElement).toBe(document.body)
  await redraw([])
  expect(document.activeElement).toBe(box())
})

test('focus the user moved elsewhere before the card went stays there', async () => {
  pane(['r1'])
  approve('r1').focus()
  act(() => approve('r1').click())
  host.querySelector<HTMLElement>('[data-outside]')!.focus()
  await redraw([])
  expect(document.activeElement).toBe(host.querySelector('[data-outside]'))
})

test('a card answered in another window takes no focus anywhere', async () => {
  pane(['r1', 'r2'])
  approve('r1').focus()
  await redraw(['r2'])
  expect(document.activeElement).not.toBe(approve('r2'))
  expect(document.activeElement).not.toBe(box())
})

test('in the Inbox, focus stays in the popup: the next row, else the popup itself', async () => {
  const inbox = (waiting: string[]) =>
    act(() =>
      root.render(
        <Tooltip.Provider delayDuration={0}>
          <div data-chat-pane>
            <div data-composer>
              <textarea aria-label="Message" />
            </div>
          </div>
          <div data-popup="inbox" tabIndex={-1}>
            <ul>
              {waiting.map((id) => (
                <li key={id} data-inbox-entry={id}>
                  <button type="button" data-inbox-row>
                    {id}
                  </button>
                  <PermissionPrompt permission={ask(id)} chat={chat} connected send={() => {}} />
                </li>
              ))}
            </ul>
          </div>
        </Tooltip.Provider>,
      ),
    )
  inbox(['r1', 'r2'])
  approve('r1').focus()
  act(() => approve('r1').click())
  inbox(['r2'])
  await act(async () => {})
  expect(document.activeElement).toBe(host.querySelector('[data-inbox-entry="r2"] [data-inbox-row]'))
  approve('r2').focus()
  act(() => approve('r2').click())
  inbox([])
  await act(async () => {})
  expect(document.activeElement).toBe(host.querySelector('[data-popup]'))
})

const question: Extract<Item, { kind: 'question' }> = {
  kind: 'question', requestId: 'q1', outcome: 'pending',
  questions: [{ header: 'Detail', question: 'How much?', options: [{ label: 'Brief', description: '' }, { label: 'Thorough', description: '' }], multiSelect: false }],
}
/** The Inbox as it is, in a real dialog, which takes focus itself when the focused button goes. */
async function openInbox(waiting: ('r1' | 'q1' | 'r2')[]) {
  act(() =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <Dialog.Root open>
          <Dialog.Content data-popup="inbox" aria-describedby={undefined}>
            <Dialog.Title>Inbox</Dialog.Title>
            <input aria-label="Reply" />
            {waiting.map((id) => (
              <div key={id} data-inbox-entry={id}>
                <button type="button" data-inbox-row>
                  {id}
                </button>
                {id === 'q1' ? (
                  <QuestionCard item={question} chat={chat} connected send={() => {}} />
                ) : (
                  <PermissionPrompt permission={ask(id)} chat={chat} connected send={() => {}} />
                )}
              </div>
            ))}
          </Dialog.Content>
        </Dialog.Root>
      </Tooltip.Provider>,
    ),
  )
  await act(async () => {})
}
const popup = () => document.querySelector<HTMLElement>('[data-popup]')!
const answerIn = (id: string) => {
  const entry = popup().querySelector(`[data-inbox-entry="${id}"]`)!
  const button = (label: string) => [...entry.querySelectorAll('button')].find((b) => b.textContent!.startsWith(label))!
  if (id === 'q1') act(() => button('Brief').click())
  return id === 'q1' ? button('Submit') : entry.querySelector<HTMLButtonElement>('[data-card-focus]')!
}

describe.each(['r1', 'q1'] as const)('the Inbox takes focus before the hand-on does (%s)', (id) => {
  test.each(['the pressed button', 'the popup, where a click leaves it in WebKit'])('from %s it goes on to the next row', async (from) => {
    await openInbox([id, 'r2'])
    const button = answerIn(id)
    const start = from === 'the pressed button' ? button : popup()
    start.focus()
    expect(document.activeElement).toBe(start)
    act(() => button.click())
    await openInbox(['r2'])
    expect(document.activeElement).toBe(popup().querySelector('[data-inbox-row]'))
  })

  test('what the user moved to inside the popup keeps it', async () => {
    await openInbox([id, 'r2'])
    const button = answerIn(id)
    button.focus()
    act(() => button.click())
    const reply = popup().querySelector('input')!
    reply.focus()
    await openInbox(['r2'])
    expect(document.activeElement).toBe(reply)
  })
})

/** The question's card while it waits, a permission card after it, and the message box. */
async function asking(waits: boolean, then: string[] = []) {
  act(() =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <div data-chat-pane>
          {waits && <QuestionCard item={question} chat={chat} connected send={() => {}} />}
          {then.map((id) => (
            <PermissionPrompt key={id} permission={ask(id)} chat={chat} connected send={() => {}} />
          ))}
          <div data-composer>
            <textarea aria-label="Message" />
          </div>
        </div>
      </Tooltip.Provider>,
    ),
  )
  await act(async () => {})
}
const press = (label: string) => act(() => [...host.querySelectorAll('button')].find((b) => b.textContent!.startsWith(label))!.click())

test.each(['Submit', 'Skip'])('%s on a question hands focus to the message box, or to the next card waiting', async (button) => {
  await asking(true)
  press('Brief')
  press(button)
  await asking(false)
  expect(document.activeElement).toBe(box())
  box().blur()
  await asking(true, ['r1'])
  press('Brief')
  press(button)
  await asking(false, ['r1'])
  expect(document.activeElement).toBe(approve('r1'))
})

test('a question that comes just after an answered approval takes focus from the message box, as an approval would', async () => {
  await asking(false, ['r1'])
  act(() => approve('r1').click())
  await asking(false)
  expect(document.activeElement).toBe(box())
  await asking(true)
  expect(host.querySelector('[data-question]')!.contains(document.activeElement)).toBe(true)
})

test('on a touch screen a sent question brings up no keyboard, and one answered elsewhere moves nothing', async () => {
  await asking(true)
  await asking(false)
  expect(document.activeElement).toBe(document.body)
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  await asking(true)
  press('Brief')
  press('Submit')
  await asking(false)
  expect(document.activeElement).not.toBe(box())
  vi.unstubAllGlobals()
})
