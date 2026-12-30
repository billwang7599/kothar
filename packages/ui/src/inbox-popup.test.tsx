// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, PanelTab } from '@kothar/core/shared'
import { APPROVE_FROM_INBOX, SHOW_PLAN, WAIT_TEXT } from '../../../extensions/plan/index.ts'
import { Waits } from './chat/above-composer.tsx'
import { PermissionPrompt } from './chat/permission.tsx'
import { FOLDED_MS, InboxPopup } from './inbox-popup.tsx'
import { Inbox } from './inbox-late.tsx'
import { INBOX_ID, INBOX_TARGET, inboxEntries, inboxLabel, openNotice, setWaiting, toggleInbox } from './inbox.ts'
import { LeftSidebar } from './left-sidebar.tsx'
import { deliver } from './notifications.ts'
import { reloadSides } from './panel-sides.ts'
import { currentPopup, openPopup } from './panel-tab.ts'
import { reloadShortcuts, shortcutActions, useShortcuts } from './shortcuts.ts'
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
// A space whose plan waits (Plan's own wait): Show plan in the bar and the Inbox, Approve on the Inbox card only.
const PLAN_WAIT = { extension: 'plan', text: WAIT_TEXT, buttons: [SHOW_PLAN, APPROVE_FROM_INBOX] }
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
  openPopup(null)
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

// The app in small: the open chat's card where the chat shows it, and the Inbox over it.
function App({ chats, start }: { chats: ChatView[]; start: string }) {
  const [selected, select] = useState(start)
  const open = chats.find((c) => c.id === selected)!
  const card = open.items.find((i) => i.kind === 'permission')
  return wrap(
    <>
      <button type="button">Opener</button>
      <main data-testid="chat" data-open={selected}>
        {card?.kind === 'permission' && (
          <PermissionPrompt permission={card} chat={open} connected send={(m) => sent.push(m)} />
        )}
      </main>
      <InboxPopup extensions={[]} chats={chats} selectedId={selected} connected send={(m) => sent.push(m)} select={select} />
    </>,
  )
}
const render = (chats: ChatView[], start = chats[0]!.id) => act(() => root.render(<App chats={chats} start={start} />))
const popup = () => document.querySelector<HTMLElement>(`[data-popup="${INBOX_ID}"]`)
const inChat = () => host.querySelector<HTMLElement>('[data-testid="chat"]')!
// Lets a closing popup's exit finish.
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 50))))
const buttonIn = (el: ParentNode, name: string) =>
  [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === name)

test('answering in the Inbox resolves the chat’s card too, with one respond sent', () => {
  vi.useFakeTimers()
  const a = waiting('a', 'r1', 'Payments')
  render([a])
  act(() => openPopup(INBOX_ID))
  act(() => buttonIn(popup()!, 'Approve')!.click())
  expect(sent).toEqual([{ type: 'permission.respond', chatId: 'a', requestId: 'r1', allow: true }])
  render([answered(a, 'allowed')])
  expect(buttonIn(inChat(), 'Approve')).toBeUndefined()
  expect(popup()!.querySelector('[data-inbox-entry]')).toBeNull()
  const folded = popup()!.querySelector('[data-inbox-folded]')!
  expect(folded.textContent).toContain('Approved')
  expect(folded.closest('section')!.querySelector('h3')!.textContent).toBe('Payments')
  act(() => void vi.advanceTimersByTime(FOLDED_MS + 50))
  expect(popup()!.querySelector('[data-inbox-folded]')).toBeNull()
  expect(popup()!.textContent).toContain('Nothing needs you.')
})

test('answering in the chat takes the card out of the Inbox, with one respond sent', () => {
  const a = waiting('a', 'r1')
  render([a])
  act(() => openPopup(INBOX_ID))
  act(() => buttonIn(inChat(), 'Deny')!.click())
  expect(sent).toEqual([{ type: 'permission.respond', chatId: 'a', requestId: 'r1', allow: false }])
  render([answered(a, 'denied')])
  expect(popup()!.querySelector('[data-inbox-entry]')).toBeNull()
  expect(popup()!.querySelector('[data-inbox-folded]')!.textContent).toContain('Denied')
})

test('a waiting plan’s Inbox card has Approve beside Show plan; Approve answers the wait and the card goes', () => {
  vi.useFakeTimers()
  const a = planWaiting('a', 'Payments')
  render([a])
  act(() => openPopup(INBOX_ID))
  const card = popup()!.querySelector<HTMLElement>('[data-inbox-entry]')!
  expect(card.querySelector('[data-inbox-head]')!.textContent).toBe('Plan ready')
  expect([...card.querySelectorAll('button')].map((b) => b.textContent?.trim()).filter((t) => t === 'Show plan' || t === 'Approve')).toEqual([
    'Show plan',
    'Approve',
  ])
  // The row says "Plan ready" once; the card under it holds only its answers, and it names the card's region.
  const panel = card.querySelector<HTMLElement>('[data-inbox-panel]')!
  expect(panel.getAttribute('aria-label')).toContain('Plan ready')
  expect(panel.textContent).not.toContain('Plan ready')
  // One primary: Approve, what the user came to do. Show plan is a quiet ghost beside it.
  const primary = [...card.querySelectorAll('button')].filter((b) => b.className.includes('bg-accent'))
  expect(primary.map((b) => b.textContent?.trim())).toEqual(['Approve'])
  expect(buttonIn(card, 'Show plan')!.className).toContain('border-transparent')
  expect(buttonIn(card, 'Show plan')!.className).not.toContain('bg-raised')
  act(() => buttonIn(card, 'Approve')!.click())
  // The same answer the plan's card gives, through Plan's own approve: one wait answer, nothing else.
  expect(sent).toEqual([{ type: 'extension.wait.answer', chatId: 'a', extension: 'plan', button: 'approve' }])
  // The core ends the wait as the work starts: the card leaves the Inbox.
  render([{ ...a, status: 'running', waits: [] }])
  expect(popup()!.querySelector('[data-inbox-entry]')).toBeNull()
  act(() => void vi.advanceTimersByTime(FOLDED_MS + 50))
  expect(popup()!.textContent).toContain('Nothing needs you.')
})

test('the bar above the composer leaves the Inbox-only Approve out', () => {
  const a = planWaiting('a')
  act(() => root.render(wrap(<Waits chat={a} waits={[{ chat: a, wait: PLAN_WAIT }]} connected send={(m) => sent.push(m)} />)))
  const buttons = [...host.querySelectorAll('button')].map((b) => b.textContent?.trim())
  expect(buttons).toEqual(['Show plan'])
  // The bar is as it was: it says what waits, and Show plan is its one primary.
  expect(host.textContent).toContain('Plan ready')
  expect(buttonIn(host, 'Show plan')!.className).toContain('bg-accent')
})

test('the empty state', () => {
  render([chat('a')])
  act(() => openPopup(INBOX_ID))
  expect(popup()!.textContent).toContain('Nothing needs you.')
})

test('empty, the Inbox is a small sheet with a glyph, what lands there and its keys, and grows once a card arrives', () => {
  render([chat('a')])
  act(() => openPopup(INBOX_ID))
  const sheet = popup()!
  // Sized to what it says: no resize corner or maximise, not a window-sized box around one line.
  expect(sheet.hasAttribute('data-compact')).toBe(true)
  expect(sheet.querySelector('[aria-label^="Resize"], [aria-label^="Maximise"]')).toBeNull()
  const empty = sheet.querySelector('[data-empty-state]')!
  expect(empty.querySelector('svg')).not.toBeNull()
  expect(empty.textContent).toContain('Approvals, questions and replies from your spaces land here.')
  expect(empty.querySelector('[data-empty-key="inbox"] kbd')!.textContent).not.toBe('')
  render([waiting('a', 'r1')])
  expect(popup()!.hasAttribute('data-compact')).toBe(false)
  expect(popup()!.querySelector('[aria-label^="Maximise"]')).not.toBeNull()
})

test('a long space name wraps between words above its rows instead of being cut', () => {
  render([waiting('a', 'r1')])
  act(() => openPopup(INBOX_ID))
  const heading = popup()!.querySelector('section h3')!
  expect(heading.className).not.toContain('truncate')
  expect(heading.className).toContain('wrap-break-word')
})

test('a space’s name heads its group as the user wrote it: sans semibold, not a mono capital kicker', () => {
  render([waiting('a', 'r1', 'Design system with a rather long name')])
  act(() => openPopup(INBOX_ID))
  const heading = popup()!.querySelector<HTMLElement>('section h3')!
  expect(heading.textContent).toBe('Design system with a rather long name')
  expect(heading.className).not.toContain('label-k')
  expect(heading.className).not.toMatch(/\b(uppercase|font-mono)\b/)
  expect(heading.className).toContain('font-semibold')
  expect(heading.className).toContain('text-text')
})

test('each card is one short row: who or what, one line that fills the row, and its time; the card itself waits for Enter', () => {
  const long = chat('b', {
    name: 'Billing',
    status: 'waiting',
    items: [{ kind: 'permission', ...ask('r2'), summary: 'npm run test -- --watch=false --reporter=verbose', command: 'npm run test -- --watch=false --reporter=verbose' }],
  })
  render([waiting('a', 'r1', 'Website'), long])
  act(() => openPopup(INBOX_ID))
  const rows = [...popup()!.querySelectorAll<HTMLButtonElement>('[data-inbox-row]')]
  expect(rows).toHaveLength(2)
  // Who or what, then the line without the space's name (its group's heading says it), then the time.
  expect(rows.map((r) => r.querySelector('[data-inbox-head]')!.textContent)).toEqual(['Approval', 'Approval'])
  expect(rows[0]!.querySelector('[data-inbox-line]')!.textContent).toBe('Run ls -la')
  expect(rows[0]!.querySelector('[data-waited]')!.textContent).toBe('now')
  // One line that fills the row before its "…": cut between words, "Run cd /a/long/path" read just "Run cd…".
  const line = rows[1]!.querySelector('[data-inbox-line]')!
  expect(line.innerHTML).not.toContain('line-clamp')
  expect(line.querySelector('[data-text="preview"]')!.textContent).toBe('Run npm run test -- --watch=false --reporter=verbose')
  // Closed: no card and no Approve until a row opens.
  expect(rows.every((r) => r.getAttribute('aria-expanded') === 'false')).toBe(true)
  expect(buttonIn(popup()!, 'Approve')).toBeUndefined()
  act(() => rows[1]!.click())
  expect(rows[1]!.getAttribute('aria-expanded')).toBe('true')
  const panel = popup()!.querySelector(`#${CSS.escape(rows[1]!.getAttribute('aria-controls')!)}`)!
  expect(buttonIn(panel, 'Approve')).toBeDefined()
  expect(buttonIn(panel, 'Open chat')).toBeDefined()
  // One open at a time.
  act(() => rows[0]!.click())
  expect(rows.map((r) => r.getAttribute('aria-expanded'))).toEqual(['true', 'false'])
})

test('a lone card shows open; closing it leaves just its row', () => {
  render([waiting('a', 'r1')])
  act(() => openPopup(INBOX_ID))
  const row = popup()!.querySelector<HTMLButtonElement>('[data-inbox-row]')!
  expect(row.getAttribute('aria-expanded')).toBe('true')
  expect(buttonIn(popup()!, 'Approve')).toBeDefined()
  act(() => row.click())
  expect(row.getAttribute('aria-expanded')).toBe('false')
})

test('keyboard first: the first row takes focus, ↑↓ move between rows across spaces, Enter opens one', async () => {
  render([waiting('a', 'r1', 'Website'), waiting('b', 'r2', 'Billing'), planWaiting('c', 'Payments')])
  act(() => openPopup(INBOX_ID))
  const rows = () => [...popup()!.querySelectorAll<HTMLButtonElement>('[data-inbox-row]')]
  await vi.waitFor(() => expect(document.activeElement).toBe(rows()[0]))
  const press = (key: string) =>
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  press('ArrowDown')
  expect(document.activeElement).toBe(rows()[1])
  press('ArrowDown')
  expect(document.activeElement).toBe(rows()[2])
  press('ArrowDown')
  expect(document.activeElement).toBe(rows()[2])
  press('ArrowUp')
  press('Home')
  expect(document.activeElement).toBe(rows()[0])
  press('End')
  expect(document.activeElement).toBe(rows()[2])
  // Enter on a button clicks it: the row opens to its card.
  const plan = rows().find((r) => r.querySelector('[data-inbox-head]')!.textContent === 'Plan ready')!
  act(() => plan.click())
  expect(plan.getAttribute('aria-expanded')).toBe('true')
  const panel = popup()!.querySelector(`#${CSS.escape(plan.getAttribute('aria-controls')!)}`)!
  expect(buttonIn(panel, 'Approve')).toBeDefined()
})

test('Open chat switches to the card’s space and puts focus on its card there', async () => {
  render([chat('here'), waiting('there', 'r2', 'Website')])
  act(() => openPopup(INBOX_ID))
  const entry = popup()!.querySelector('[data-inbox-entry]')!
  expect(entry.textContent).toContain('Website')
  // The agent's last words show above the opened card.
  expect(entry.textContent).toContain('Listing first.')
  act(() => buttonIn(entry, 'Open chat')!.click())
  await settle()
  await settle()
  expect(popup()).toBeNull()
  expect(inChat().dataset.open).toBe('there')
  await vi.waitFor(() => expect(document.activeElement).toBe(buttonIn(inChat(), 'Approve')))
})

test('the shortcut opens and closes the Inbox, and focus comes back on close', async () => {
  function Keys() {
    useShortcuts({ inbox: toggleInbox })
    return null
  }
  act(() => root.render(wrap(<><Keys /><App chats={[waiting('a', 'r1')]} start="a" /></>)))
  const opener = buttonIn(host, 'Opener')!
  opener.focus()
  // jsdom isn't a Mac, so the default is the one off macOS.
  expect(shortcutActions().find((a) => a.id === 'inbox')!.defaultKeys).toBe('Mod+Shift+E')
  const press = () =>
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true })))
  press()
  expect(currentPopup()).toBe(INBOX_ID)
  expect(popup()).not.toBeNull()
  press()
  await settle()
  expect(popup()).toBeNull()
  await vi.waitFor(() => expect(document.activeElement).toBe(opener))
})

test('the Inbox is no launcher row, even with a saved order from before; a saved id no panel has shows no tab bar', () => {
  localStorage.setItem('kothar.panelSides', JSON.stringify({ left: ['extension:notes/notes', 'context'], right: [] }))
  reloadSides()
  const panels: PanelTab[] = [{ extension: 'notes', id: 'notes', title: 'Notes', icon: 'note', placement: 'popup', launcher: true }]
  act(() => root.render(wrap(<LeftSidebar panels={panels} nav={(l) => <nav>{l}</nav>} footer={null} />)))
  // The old Context tab's id is ignored: Spaces alone needs no tab bar.
  expect(host.querySelector('header [role="toolbar"]')).toBeNull()
  const rows = [...host.querySelectorAll<HTMLButtonElement>('[data-launcher-rows] button')]
  expect(rows.map((b) => b.getAttribute('aria-label'))).toEqual(['Inbox', 'Notes'])
})

test("the left sidebar's Inbox row, first above the launchers, shows the count, keeps its keys in its hint and opens the Inbox", () => {
  const chats = [waiting('a', 'r1'), waiting('b', 'r2')]
  act(() => setWaiting(inboxEntries(chats).length))
  const panels: PanelTab[] = [{ extension: 'notes', id: 'notes', title: 'Notes', icon: 'note', placement: 'popup', launcher: true }]
  act(() => root.render(wrap(<LeftSidebar panels={panels} nav={(l) => <nav>{l}</nav>} footer={null} />)))
  const inbox = host.querySelector<HTMLButtonElement>(`[data-nav-row="${INBOX_ID}"]`)!
  expect(inbox).toBe(host.querySelector('[data-launcher-rows] button'))
  expect(inbox.getAttribute('aria-label')).toBe(inboxLabel(2))
  expect(inbox.querySelector('[data-launcher-name]')!.textContent).toBe('Inbox')
  // The count is in view, not only on hover; the keys are in its hint, as the other rows keep theirs.
  expect(inbox.querySelector('[data-badge]')!.textContent).toBe('2')
  expect(inbox.querySelector('kbd')).toBeNull()
  expect(inbox.hasAttribute('data-hint')).toBe(true)
  act(() => inbox.click())
  expect(currentPopup()).toBe(INBOX_ID)
  act(() => inbox.click())
  expect(currentPopup()).toBeNull()
  act(() => setWaiting(0))
})

test('the live region speaks when a card arrives, not when one leaves', () => {
  const render = (chats: ChatView[]) => act(() => root.render(<Inbox extensions={[]} chats={chats} selectedId="a" connected send={() => {}} select={() => {}} />))
  render([chat('a')])
  const region = () => document.querySelector('[data-inbox-announcer]')!
  expect(region().getAttribute('aria-live')).toBe('polite')
  expect(region().textContent).toBe('')
  render([waiting('a', 'r1')])
  expect(region().textContent).toBe('1 card needs you in the Inbox')
  render([waiting('a', 'r1'), waiting('b', 'r2')])
  expect(region().textContent).toBe('2 cards need you in the Inbox')
  render([waiting('a', 'r1')])
  expect(region().textContent).toBe('2 cards need you in the Inbox')
})

test('the Inbox opened before its code is in opens once it is, and speaks up without it', async () => {
  vi.resetModules()
  const { Inbox } = await import('./inbox-late.tsx')
  const { openPopup } = await import('./panel-tab.ts')
  act(() =>
    root.render(
      <Tooltip.Provider>
        <LazyMotion features={domAnimation}>
          <Inbox extensions={[]} chats={[waiting('a', 'r1')]} selectedId="a" connected send={() => {}} select={() => {}} />
        </LazyMotion>
      </Tooltip.Provider>,
    ),
  )
  expect(document.querySelector('[data-inbox-announcer]')).not.toBeNull()
  const popup = () => document.querySelector(`[data-popup="${INBOX_ID}"] [data-inbox-row]`)
  act(() => openPopup(INBOX_ID))
  expect(popup()).toBeNull()
  await act(() => import('./inbox-popup.tsx'))
  await vi.waitFor(() => expect(popup()).not.toBeNull())
  act(() => openPopup(null))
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
  expect(currentPopup()).toBe(INBOX_ID)
  deliver({ title: 'a', body: '', open: 'a' }, open)
  shown[1]!.onclick!()
  expect(opened).toEqual(['a'])
  vi.unstubAllGlobals()
})

test('with a few rows the Inbox is only as tall as they are, keeping its width and top, so a row opening grows it down', () => {
  render([planWaiting('a', 'Garden planner')])
  act(() => openPopup(INBOX_ID))
  const sheet = popup()!
  expect(sheet.hasAttribute('data-compact')).toBe(false)
  const classes = sheet.className.split(/\s+/)
  expect(classes).toContain('max-h-[88vh]')
  expect(classes).not.toContain('h-[88vh]')
  expect(classes).toContain('top-[6vh]')
})

test('a row is read aloud with one pause between its parts, never ". ," after a full stop', () => {
  render([planWaiting('a', 'Garden planner')])
  act(() => openPopup(INBOX_ID))
  const row = popup()!.querySelector('[data-inbox-row]')!
  const spoken = row.textContent!.replace(/\s+/g, ' ')
  expect(spoken).not.toMatch(/\.\s*,/)
  expect(spoken).toMatch(/Waiting /)
  render([waiting('a', 'r1')])
  const ask = popup()!.querySelector('[data-inbox-row]')!.textContent!.replace(/\s+/g, ' ')
  expect(ask).toMatch(/, waiting /)
  expect(ask).not.toMatch(/\.\s*,/)
})
