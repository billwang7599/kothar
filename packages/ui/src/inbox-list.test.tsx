// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatEntry, ClientMessage, PanelTab } from '@kothar/core/shared'
import { SHOW_PLAN, WAIT_TEXT } from '../../../extensions/plan/index.ts'
import { Waits } from './chat/above-composer.tsx'
import { PermissionPrompt } from './chat/permission.tsx'
import { FOLDED_MS, InboxList } from './inbox-list.tsx'
import { inboxShown, showInbox, useInboxShown } from './inbox-shown.ts'
import { InboxNews, InboxView } from './inbox-view.tsx'
import { INBOX_ID, INBOX_TARGET, inboxEntries, inboxLabel, openNotice, setWaiting } from './inbox.ts'
import { LeftSidebar } from './left-sidebar.tsx'
import { deliver } from './notifications.ts'
import { reloadSides } from './panel-sides.ts'
import { reloadShortcuts } from './shortcuts.ts'
import type { ChatView, Permission } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (id: string, over: Partial<ChatView> = {}): ChatView => ({
  id,
  name: id,
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...over,
})
const ask = (requestId: string, outcome: Permission['outcome'] = 'pending'): Permission => ({
  requestId,
  name: 'Bash',
  toolKind: 'shell',
  summary: 'ls -la',
  input: {},
  outcome,
})
const waiting = (id: string, requestId: string, name = id) =>
  chat(id, { name, status: 'waiting', items: [{ kind: 'text', text: 'Listing first.' }, { kind: 'permission', ...ask(requestId) }] })
// A space whose plan waits (Plan's own wait): Show plan, in the bar and on Home.
const PLAN_WAIT = { extension: 'plan', text: WAIT_TEXT, buttons: [SHOW_PLAN] }
const planWaiting = (id: string, name = id) => chat(id, { name, status: 'waiting', items: [{ kind: 'text', text: 'Here is the plan.' }], waits: [PLAN_WAIT] })
const answered = (c: ChatView, outcome: Permission['outcome']): ChatView => ({
  ...c,
  status: 'running',
  items: c.items.map((i) => (i.kind === 'permission' ? { ...i, outcome } : i)),
})

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]

beforeEach(() => {
  localStorage.clear()
  reloadSides()
  reloadShortcuts()
  showInbox(false)
  sent = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const wrap = (node: React.ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
      <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)

// The app in small: the open chat's card where the chat shows it, and the Inbox while it shows.
function App({ chats, start }: { chats: ChatView[]; start: string }) {
  const [selected, select] = useState(start)
  const inInbox = useInboxShown()
  const open = chats.find((c) => c.id === selected)!
  const card = open.items.find((i) => i.kind === 'permission')
  return wrap(
    <>
      <main data-testid="chat" data-open={selected}>
        {card?.kind === 'permission' && (
          <PermissionPrompt permission={card} chat={open} connected send={(m) => sent.push(m)} />
        )}
      </main>
      {inInbox && <InboxList loaded newSpace={() => {}} extensions={[]} chats={chats} connected send={(m) => sent.push(m)} select={(id) => (showInbox(false), select(id))} />}
    </>,
  )
}
const render = (chats: ChatView[], start = chats[0]!.id) => act(() => root.render(<App chats={chats} start={start} />))
const list = () => document.querySelector<HTMLElement>('[data-inbox]')
const inChat = () => host.querySelector<HTMLElement>('[data-testid="chat"]')!
const buttonIn = (el: ParentNode, name: string) =>
  [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === name)

test('answering in the Inbox resolves the chat’s card too, with one respond sent', () => {
  vi.useFakeTimers()
  const a = waiting('a', 'r1', 'Payments')
  render([a])
  act(() => showInbox(true))
  act(() => buttonIn(list()!, 'Approve')!.click())
  expect(sent).toEqual([{ type: 'permission.respond', chatId: 'a', requestId: 'r1', allow: true }])
  render([answered(a, 'allowed')])
  expect(buttonIn(inChat(), 'Approve')).toBeUndefined()
  expect(list()!.querySelector('[data-inbox-entry]')).toBeNull()
  const folded = list()!.querySelector('[data-inbox-folded]')!
  expect(folded.textContent).toContain('Approved')
  expect(folded.textContent).toBe('ApprovedPayments')
  act(() => void vi.advanceTimersByTime(FOLDED_MS + 50))
  expect(list()!.querySelector('[data-inbox-folded]')).toBeNull()
  expect(list()!.querySelector('[data-inbox-rows]')).toBeNull()
})

test('answering in the chat takes the card out of the Inbox, with one respond sent', () => {
  const a = waiting('a', 'r1')
  render([a])
  act(() => showInbox(true))
  act(() => buttonIn(inChat(), 'Deny')!.click())
  expect(sent).toEqual([{ type: 'permission.respond', chatId: 'a', requestId: 'r1', allow: false }])
  render([answered(a, 'denied')])
  expect(list()!.querySelector('[data-inbox-entry]')).toBeNull()
  expect(list()!.querySelector('[data-inbox-folded]')!.textContent).toContain('Denied')
})

test('a waiting plan’s card on Home has Show plan as its one button: no Approve for steps it doesn’t show', () => {
  const a = planWaiting('a', 'Payments')
  render([a])
  act(() => showInbox(true))
  const card = list()!.querySelector<HTMLElement>('[data-inbox-entry]')!
  expect(card.querySelector('[data-inbox-line]')!.textContent).toBe('Plan ready')
  // The row says "Plan ready" once; the card under it holds only its answer, and it names the card's region.
  const panel = card.querySelector<HTMLElement>('[data-inbox-panel]')!
  expect(panel.getAttribute('aria-label')).toContain('Plan ready')
  expect(panel.textContent).not.toContain('Plan ready')
  expect(buttonIn(card, 'Approve')).toBeUndefined()
  expect(buttonIn(card, 'Show plan')!.className).toContain('bg-accent')
  act(() => buttonIn(card, 'Show plan')!.click())
  expect(sent).toEqual([{ type: 'extension.wait.answer', chatId: 'a', extension: 'plan', button: 'show' }])
})

// An extension's own wait with an answer only Home offers (ExtensionWaitButton.inbox).
const DEPLOY_WAIT = {
  extension: 'deploy',
  text: 'Ready to deploy',
  buttons: [{ id: 'log', label: 'Show log', primary: true }, { id: 'go', label: 'Deploy', primary: true, inbox: true }],
}

test('a button marked for the Inbox leads on Home’s card, with the bar’s own primary a ghost beside it; answered, the card goes', () => {
  vi.useFakeTimers()
  const a = chat('a', { name: 'Payments', status: 'waiting', waits: [DEPLOY_WAIT] })
  render([a])
  act(() => showInbox(true))
  const card = list()!.querySelector<HTMLElement>('[data-inbox-entry]')!
  const primary = [...card.querySelectorAll('button')].filter((b) => b.className.includes('bg-accent'))
  expect(primary.map((b) => b.textContent?.trim())).toEqual(['Deploy'])
  expect(buttonIn(card, 'Show log')!.className).toContain('border-transparent')
  expect(buttonIn(card, 'Show log')!.className).not.toContain('bg-raised')
  act(() => buttonIn(card, 'Deploy')!.click())
  expect(sent).toEqual([{ type: 'extension.wait.answer', chatId: 'a', extension: 'deploy', button: 'go' }])
  render([{ ...a, status: 'running', waits: [] }])
  expect(list()!.querySelector('[data-inbox-entry]')).toBeNull()
  expect(list()!.querySelector('[data-inbox-folded]')!.textContent).toContain('Answered')
  act(() => void vi.advanceTimersByTime(FOLDED_MS + 50))
  expect(list()!.querySelector('[data-inbox-rows]')).toBeNull()
})

test('a wait with one button has no card around it: the button leads on Open chat’s line; two buttons, or one that asks first or ends it, keep the card', () => {
  const wait = (id: string, buttons: object[]) => ({ ...planWaiting(id), waits: [{ extension: 'plan', text: WAIT_TEXT, buttons }] }) as ChatView
  const panel = () => list()!.querySelector<HTMLElement>('[data-inbox-panel]')!
  const card = () => panel().querySelector('[aria-label="Waiting for you"]')
  render([wait('a', [SHOW_PLAN])])
  act(() => showInbox(true))
  expect(card()).toBeNull()
  const show = buttonIn(panel(), 'Show plan')!
  expect(show.className).toContain('bg-accent')
  expect(show.parentElement).toBe(buttonIn(panel(), 'Open chat')!.parentElement)
  act(() => show.click())
  expect(sent).toEqual([{ type: 'extension.wait.answer', chatId: 'a', extension: 'plan', button: 'show' }])
  for (const buttons of [[SHOW_PLAN, { id: 'no', label: 'Drop it' }], [{ ...SHOW_PLAN, closes: true }], [{ ...SHOW_PLAN, confirm: { title: 'Sure?' } }]]) {
    render([wait('a', buttons)])
    expect(card()).not.toBeNull()
  }
  // An approval keeps its card too.
  render([waiting('a', 'r1')])
  const row = list()!.querySelector<HTMLElement>('[data-inbox-of="a"]')!
  if (!row.querySelector('[data-inbox-panel]')) act(() => row.querySelector<HTMLElement>('[data-inbox-row]')!.click())
  expect(buttonIn(row, 'Approve')!.closest('[data-request]')).not.toBeNull()
})

test('stopped while its approval waits, a space’s card never reads Approved', () => {
  const a = waiting('a', 'r1')
  render([a])
  act(() => showInbox(true))
  render([{ ...a, status: 'stopping' }])
  expect(list()!.querySelector('[data-inbox-folded]')!.textContent).toMatch(/^Cancelled/)
  expect(list()!.textContent).not.toContain('Approved')
})

test('the bar above the composer leaves an Inbox-only button out', () => {
  const a = chat('a', { status: 'waiting', waits: [DEPLOY_WAIT] })
  act(() => root.render(wrap(<Waits chat={a} waits={[{ chat: a, wait: DEPLOY_WAIT }]} connected send={(m) => sent.push(m)} />)))
  expect([...host.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['Show log'])
  expect(host.textContent).toContain('Ready to deploy')
  expect(buttonIn(host, 'Show log')!.className).toContain('bg-accent')
})

test('the empty state', () => {
  render([chat('a')])
  act(() => showInbox(true))
  expect(list()!.textContent).toContain('Nothing needs you.')
})

test('with nothing waiting, one line says so, and only there', () => {
  render([{ ...chat('a'), doneAt: '2026-01-01T00:00:00.000Z', readAt: '2026-01-02T00:00:00.000Z' }])
  act(() => showInbox(true))
  expect(list()!.textContent!.match(/Nothing needs you/g)).toHaveLength(1)
  expect(list()!.querySelector('[data-inbox-rows]')).toBeNull()
  render([waiting('a', 'r1')])
  expect(list()!.textContent).not.toContain('Nothing needs you')
})

test('a long space name wraps between words in its row instead of being cut', () => {
  render([waiting('a', 'r1', 'Design system with a rather long name')])
  act(() => showInbox(true))
  const head = list()!.querySelector('[data-inbox-head]')!
  expect(head.textContent).toBe('Design system with a rather long name')
  expect(head.className).not.toContain('truncate')
  expect(head.className).toContain('wrap-break-word')
})

test('a space with several cards has a row for each, together; what each asks is in plain words', () => {
  const at = (minute: number, entry: object) => ({ ...entry, at: `2026-01-02T00:0${minute}:00.000Z` }) as ChatEntry
  const two = chat('b', {
    name: 'Billing',
    entries: [at(1, { type: 'permission.requested', requestId: 'r2' }), at(4, { type: 'question.asked', requestId: 'q1' })],
    status: 'waiting',
    items: [{ kind: 'permission', ...ask('r2') }, { kind: 'question', requestId: 'q1', outcome: 'pending', questions: [{ question: 'Which style?', header: 'Style', multiSelect: false, options: [] }, { question: 'And size?', header: 'Size', multiSelect: false, options: [] }] }],
  })
  const plan = planWaiting('shed', 'Shed')
  const made = { ...plan, entries: [at(2, { type: 'text' })], items: [...plan.items, { kind: 'note' as const, text: 'Plan: Tidy the shed', extension: 'plan', view: { id: 'card', key: 'k' } }] }
  const space = chat('d', { name: 'Garden', status: 'waiting', entries: [at(3, { type: 'permission.requested', requestId: 'r3' })], items: [{ kind: 'permission', ...ask('r3'), name: 'Make a space', buttons: { allow: 'Make it', deny: 'Not now' } }] })
  render([two, made, space])
  act(() => showInbox(true))
  const said = [...list()!.querySelectorAll('[data-inbox-row]')].map((r) => [r.querySelector('[data-inbox-head]')!.textContent, r.querySelector('[data-inbox-line]')!.textContent])
  expect(said).toEqual([
    ['Billing', 'Approve: run ls -la'],
    ['Billing', 'Asks: Which style? (+1 more)'],
    ['Shed', 'Plan ready: Tidy the shed'],
    ['Garden', 'Make a space?'],
  ])
  expect([...list()!.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Needs you'])
})

test('each card is one short row: its space, one line that fills the row, and its time; the card itself waits for Enter', () => {
  const long = chat('b', {
    name: 'Billing',
    status: 'waiting',
    items: [{ kind: 'permission', ...ask('r2'), summary: 'npm run test -- --watch=false --reporter=verbose', command: 'npm run test -- --watch=false --reporter=verbose' }],
  })
  render([waiting('a', 'r1', 'Website'), long])
  act(() => showInbox(true))
  const rows = [...list()!.querySelectorAll<HTMLButtonElement>('[data-inbox-row]')]
  expect(rows).toHaveLength(2)
  // The space, then the line without its name, then the time.
  expect(rows.map((r) => r.querySelector('[data-inbox-head]')!.textContent)).toEqual(['Website', 'Billing'])
  expect(rows[0]!.querySelector('[data-inbox-line]')!.textContent).toBe('Approve: run ls -la')
  expect(rows[0]!.querySelector('[data-waited]')!.textContent).toBe('just now')
  // One line that fills the row before its "…": cut between words, "Run cd /a/long/path" read just "Run cd…".
  const line = rows[1]!.querySelector('[data-inbox-line]')!
  expect(line.innerHTML).not.toContain('line-clamp')
  expect(line.querySelector('[data-text="preview"]')!.textContent).toBe('Approve: run npm run test -- --watch=false --reporter=verbose')
  expect(line.querySelector('code.font-mono')!.textContent).toBe('npm run test -- --watch=false --reporter=verbose')
  // Closed: no card and no Approve until a row opens.
  expect(rows.every((r) => r.getAttribute('aria-expanded') === 'false')).toBe(true)
  expect(buttonIn(list()!, 'Approve')).toBeUndefined()
  act(() => rows[1]!.click())
  expect(rows[1]!.getAttribute('aria-expanded')).toBe('true')
  const panel = list()!.querySelector(`#${CSS.escape(rows[1]!.getAttribute('aria-controls')!)}`)!
  expect(buttonIn(panel, 'Approve')).toBeDefined()
  // Said once: in full by the card, right over Approve.
  expect(rows[1]!.textContent).not.toContain('npm run test')
  expect(panel.textContent).toContain('npm run test -- --watch=false --reporter=verbose')
  expect(buttonIn(panel, 'Open chat')).toBeDefined()
  // One open at a time.
  act(() => rows[0]!.click())
  expect(rows.map((r) => r.getAttribute('aria-expanded'))).toEqual(['true', 'false'])
})

test('a lone card shows open; closing it leaves just its row', () => {
  render([waiting('a', 'r1')])
  act(() => showInbox(true))
  const row = list()!.querySelector<HTMLButtonElement>('[data-inbox-row]')!
  expect(row.getAttribute('aria-expanded')).toBe('true')
  expect(buttonIn(list()!, 'Approve')).toBeDefined()
  act(() => row.click())
  expect(row.getAttribute('aria-expanded')).toBe('false')
})

test('keyboard first: the first row takes focus, ↑↓ move between rows across spaces, Enter opens one', async () => {
  // Asked at known times: a card with none counts as asked just now, and could change places with another between draws.
  const asked = (c: ChatView, minute: number, requestId?: string) => ({ ...c, entries: [{ type: requestId ? 'permission.requested' : 'text.completed', requestId, at: `2026-01-01T00:0${minute}:00.000Z` }] }) as unknown as ChatView
  render([asked(waiting('a', 'r1', 'Website'), 1, 'r1'), asked(waiting('b', 'r2', 'Billing'), 2, 'r2'), asked(planWaiting('c', 'Payments'), 3)])
  act(() => showInbox(true))
  const rows = () => [...list()!.querySelectorAll<HTMLButtonElement>('[data-inbox-row]')]
  await vi.waitFor(() => expect(document.activeElement).toBe(rows()[0]))
  const press = (key: string) =>
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  press('ArrowDown')
  expect(document.activeElement).toBe(rows()[1])
  press('ArrowDown')
  expect(document.activeElement).toBe(rows()[2])
  // Nothing past the last. Before the first, the message box over them; ↓ comes back.
  press('ArrowDown')
  expect(document.activeElement).toBe(rows()[2])
  press('Home')
  expect(document.activeElement).toBe(rows()[0])
  press('ArrowUp')
  expect(document.activeElement).toBe(document.querySelector('[data-inbox-compose] textarea'))
  press('ArrowDown')
  expect(document.activeElement).toBe(rows()[0])
  press('End')
  expect(document.activeElement).toBe(rows()[2])
  // Enter on a button clicks it: the row opens to its card.
  const plan = rows().find((r) => r.querySelector('[data-inbox-head]')!.textContent === 'Payments')!
  act(() => plan.click())
  expect(plan.getAttribute('aria-expanded')).toBe('true')
  const panel = list()!.querySelector(`#${CSS.escape(plan.getAttribute('aria-controls')!)}`)!
  expect(buttonIn(panel, 'Show plan')).toBeDefined()
})

test('Open chat switches to the card’s space and puts focus on its card there', async () => {
  render([chat('here'), waiting('there', 'r2', 'Website')])
  act(() => showInbox(true))
  const entry = list()!.querySelector('[data-inbox-entry]')!
  expect(entry.textContent).toContain('Website')
  // The agent's last words show above the opened card.
  expect(entry.textContent).toContain('Listing first.')
  act(() => buttonIn(entry, 'Open chat')!.click())
  expect(list()).toBeNull()
  expect(inChat().dataset.open).toBe('there')
  await vi.waitFor(() => expect(document.activeElement).toBe(buttonIn(inChat(), 'Approve')))
})

test('the Inbox is no launcher row, even with a saved order from before; a saved id no panel has shows no tab bar', () => {
  localStorage.setItem('kothar.panelSides', JSON.stringify({ left: ['extension:notes/notes', 'context'], right: [] }))
  reloadSides()
  const panels: PanelTab[] = [{ extension: 'notes', id: 'notes', title: 'Notes', icon: 'note', placement: 'popup', launcher: true }]
  act(() => root.render(wrap(<LeftSidebar panels={panels} nav={(l) => <nav>{l}</nav>} footer={null} />)))
  // The old Context tab's id is ignored: Spaces alone needs no tab bar.
  expect(host.querySelector('header [role="toolbar"]')).toBeNull()
  const rows = [...host.querySelectorAll<HTMLButtonElement>('[data-launcher-rows] button')]
  expect(rows.map((b) => b.getAttribute('aria-label'))).toEqual(['Home', 'Search', 'Notes'])
})

test("the left sidebar's Inbox row, first above the launchers, shows the count, keeps its keys in its hint and opens the Inbox", () => {
  const chats = [waiting('a', 'r1'), waiting('b', 'r2')]
  act(() => setWaiting(inboxEntries(chats).length))
  const panels: PanelTab[] = [{ extension: 'notes', id: 'notes', title: 'Notes', icon: 'note', placement: 'popup', launcher: true }]
  act(() => root.render(wrap(<LeftSidebar panels={panels} nav={(l) => <nav>{l}</nav>} footer={null} />)))
  const inbox = host.querySelector<HTMLButtonElement>(`[data-nav-row="${INBOX_ID}"]`)!
  expect(inbox).toBe(host.querySelector('[data-launcher-rows] button'))
  expect(inbox.getAttribute('aria-label')).toBe(inboxLabel(2))
  expect(inbox.querySelector('[data-launcher-name]')!.textContent).toBe('Home')
  // The count is in view, not only on hover; the keys are in its hint, as the other rows keep theirs.
  expect(inbox.querySelector('[data-badge]')!.textContent).toBe('2')
  expect(inbox.querySelector('kbd')).toBeNull()
  expect(inbox.hasAttribute('data-hint')).toBe(true)
  act(() => inbox.click())
  expect(inboxShown()).toBe(true)
  // Marked as the page the main area shows; a second click stays there, as a second click on a space's row does.
  expect(inbox.getAttribute('aria-current')).toBe('page')
  act(() => inbox.click())
  expect(inboxShown()).toBe(true)
  act(() => setWaiting(0))
})

test('the live region speaks when a card arrives, not when one leaves', () => {
  const render = (chats: ChatView[]) => act(() => root.render(<InboxNews extensions={[]} chats={chats} />))
  render([chat('a')])
  const region = () => document.querySelector('[data-inbox-announcer]')!
  expect(region().getAttribute('aria-live')).toBe('polite')
  expect(region().textContent).toBe('')
  render([waiting('a', 'r1')])
  expect(region().textContent).toBe('1 thing needs you on Home')
  render([waiting('a', 'r1'), waiting('b', 'r2')])
  expect(region().textContent).toBe('2 things need you on Home')
  render([waiting('a', 'r1')])
  expect(region().textContent).toBe('2 things need you on Home')
})

const view = (chats: ChatView[], Shown = InboxView) => (
  <Shown loaded newSpace={() => {}} extensions={[]} chats={chats} connected send={(m) => sent.push(m)} select={() => {}} lost={false} sidebarOpen toggleSidebar={() => {}} columnPx={800} />
)

test('the Inbox opened before its code is in shows its header at once, and its rows once they load', async () => {
  vi.resetModules()
  const { InboxView } = await import('./inbox-view.tsx')
  act(() =>
    root.render(
      <Tooltip.Provider>
        <LazyMotion features={domAnimation}>
          {view([waiting('a', 'r1')], InboxView)}
        </LazyMotion>
      </Tooltip.Provider>,
    ),
  )
  expect(host.querySelector('[data-inbox-header] h2')!.textContent).toBe('Home')
  const row = () => document.querySelector('[data-inbox-view] [data-inbox-row]')
  expect(row()).toBeNull()
  await act(() => import('./inbox-list.tsx'))
  await vi.waitFor(() => expect(row()).not.toBeNull())
})

test('Esc steps out of a field to its row, keeping what’s typed, and never leaves', async () => {
  await import('./inbox-list.tsx')
  const done = chat('esc', { doneAt: '2026-01-02T00:00:00.000Z', lastTurn: { asked: 'Do it', answer: 'Done.' } })
  // The message box is on another space, so its answer has a box of its own.
  act(() => root.render(wrap(view([chat('other', { pinned: true }), done]))))
  await vi.waitFor(() => expect(host.querySelector('[data-inbox-row]')).not.toBeNull())
  act(() => host.querySelector<HTMLElement>('[data-inbox-row]')!.click())
  const field = host.querySelector<HTMLTextAreaElement>('[data-reply-box]')!
  const escape = (init: KeyboardEventInit = {}) =>
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init })))
  act(() => {
    field.focus()
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, 'half a thought')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  // Esc that closes an input method's suggestions is not for the Inbox.
  escape({ isComposing: true })
  expect(document.activeElement).toBe(field)
  escape()
  expect(document.activeElement).toBe(host.querySelector('[data-inbox-row]'))
  expect(field.value).toBe('half a thought')
  escape()
  expect(document.activeElement).toBe(host.querySelector('[data-inbox-row]'))
})

test('a merged notification opens the Inbox when clicked; a single one opens its chat', () => {
  const shown: { onclick?: () => void }[] = []
  class FakeNotification {
    static permission = 'granted'
    onclick?: () => void
    close() {}
    constructor() {
      shown.push(this)
    }
  }
  vi.stubGlobal('Notification', FakeNotification)
  const opened: string[] = []
  const open = (target: string) => openNotice(target, (id) => opened.push(id))
  deliver({ title: '3 need you', body: 'a, b, c', open: INBOX_TARGET }, open)
  shown[0]!.onclick!()
  expect(inboxShown()).toBe(true)
  deliver({ title: 'a', body: '', open: 'a' }, open)
  shown[1]!.onclick!()
  expect(opened).toEqual(['a'])
  vi.unstubAllGlobals()
})

test('a row is read aloud with one pause between its parts, never ". ," after a full stop', () => {
  render([chat('a', { name: 'Garden planner', status: 'waiting', items: [{ kind: 'question', requestId: 'q1', outcome: 'pending', questions: [{ question: 'Which style?', header: 'Style', multiSelect: false, options: [] }] }] })])
  act(() => showInbox(true))
  const row = list()!.querySelector('[data-inbox-row]')!
  // The only one, it's open, and its question is in the card.
  act(() => (row as HTMLElement).click())
  const spoken = row.textContent!.replace(/\s+/g, ' ')
  expect(spoken).not.toMatch(/\.\s*,/)
  expect(spoken).toMatch(/\? Waiting, /)
  render([waiting('a', 'r1')])
  const ask = list()!.querySelector('[data-inbox-row]')!.textContent!.replace(/\s+/g, ' ')
  expect(ask).toMatch(/, waiting, /)
  expect(ask).not.toMatch(/\.\s*,/)
})
