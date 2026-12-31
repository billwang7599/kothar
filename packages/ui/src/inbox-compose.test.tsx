// @vitest-environment jsdom
// The Inbox's message box: something new to any space, from the Inbox.
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage } from '@kothar/core/shared'
import { CANT_SEND_YET } from './chat/composer.tsx'
import { wantComposerFocus } from './composer-focus.ts'
import { draftOf, offerDraft, resetDraftsForTests, saveDraft } from './drafts.ts'
import { CONNECT_AI, EngineBlockContext, NeedsAiContext } from './engine-state.tsx'
import { InboxList } from './inbox-list.tsx'
import { forgetAsked } from './inbox-asked.ts'
import { refusedBox, setInboxTo } from './inbox-to.ts'
import { inboxShown, showInbox } from './inbox-shown.ts'
import { INBOX_TARGET, setWaiting } from './inbox.ts'
import { InboxView } from './inbox-view.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
Element.prototype.scrollIntoView ??= () => {}
Element.prototype.hasPointerCapture ??= () => false
Element.prototype.releasePointerCapture ??= () => {}

const space = (name: string, over: Partial<ChatView> = {}): ChatView => ({
  id: name.toLowerCase(),
  name,
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T12:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...over,
})
const home = space('Home', { id: 'main' })
const replied = (name: string) => space(name, { doneAt: `2026-01-02T00:00:${String(++run).padStart(2, '0')}.000Z`, lastTurn: { asked: `Do ${name}`, answer: 'Done.' } })
const asks = (name: string) =>
  space(name, { status: 'waiting', items: [{ kind: 'permission', requestId: `r-${name}`, name: 'Bash', toolKind: 'shell', summary: 'ls', input: {}, outcome: 'pending' }] })

let run = 0
let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]
let opened: string[]
let made: number
let onLine: boolean

beforeEach(() => {
  // Come to by the user, not where the window opened.
  showInbox(false)
  showInbox(true)
  localStorage.clear()
  sessionStorage.clear()
  onLine = true
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => onLine)
  setInboxTo()
  for (const id of ['main', 'blog', 'shop']) forgetAsked(id)
  sent = []
  opened = []
  made = 0
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setWaiting(0)
  resetDraftsForTests()
  vi.restoreAllMocks()
})

const show = (node: React.ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
const props = (chats: ChatView[], over: Partial<ComponentProps<typeof InboxList>> = {}): ComponentProps<typeof InboxList> => ({
  chats,
  loaded: true,
  extensions: [],
  connected: true,
  send: (m) => sent.push(m),
  select: (id) => opened.push(id),
  newSpace: () => made++,
  ...over,
})
const render = (chats: ChatView[], over?: Partial<ComponentProps<typeof InboxList>>) => show(<InboxList {...props(chats, over)} />)
const bar = () => document.querySelector<HTMLElement>('[data-inbox-compose]')!
const box = () => bar().querySelector('textarea')
const picker = () => bar().querySelector<HTMLElement>('[role="combobox"]')
const note = () => bar().querySelector('[role="status"]')!.textContent
const button = (name: string) => [...bar().querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)
const type = (text: string) =>
  act(() => {
    box()!.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
const key = (at: Element, name: string, more: object = {}) => act(() => void at.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more })))
const openPicker = () => {
  act(() => picker()!.focus())
  key(picker()!, 'Enter')
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')]
}
// Without the chosen one's tick.
const named = (option: HTMLElement) => option.textContent!.replace('✓', '')
const pick = async (name: string) => {
  const option = openPicker().find((o) => named(o) === name)!
  act(() => option.focus())
  key(option, 'Enter')
  // The menu gives focus back a moment after it closes.
  await vi.waitFor(() => expect(document.activeElement).toBe(box()))
}
const texts = () => sent.filter((m) => m.type === 'chat.send').map((m) => [m.chatId, m.text])

test('it names its space, in the picker and to a screen reader, and Enter sends there once and stays', async () => {
  render([home, space('Blog')])
  expect(box()!.getAttribute('aria-label')).toBe('Message Home')
  await pick('Blog')
  expect(box()!.placeholder).toBe('Message Blog')
  expect(picker()!.textContent).toBe('Blog')
  type('Fix the title')
  key(box()!, 'Enter')
  expect(sent).toEqual([expect.objectContaining({ type: 'chat.send', chatId: 'blog', text: 'Fix the title', draft: true, id: expect.stringMatching(/^inbox-/) })])
  expect(box()!.value).toBe('')
  expect(draftOf(INBOX_TARGET)).toBe('')
  expect(note()).toBe('Sent to Blog')
  // Said aloud only: its row under the box shows it, with the way to its chat.
  expect(bar().querySelector('[role="status"]')!.className).toBe('sr-only')
  expect(button('Open chat')).toBeUndefined()
  expect(document.querySelector('[data-inbox-of="blog"] [data-asking]')!.textContent).toBe('Working…')
  expect(opened).toEqual([])
})

test('with its AI gone after a send, the line says so where it only said "Sent" aloud', async () => {
  const at = (words?: string) => show(<NeedsAiContext value={{ words, setUp: () => {} }}><InboxList {...props([home])} /></NeedsAiContext>)
  at()
  type('Hello')
  key(box()!, 'Enter')
  expect(note()).toBe('Sent to Home')
  at(CONNECT_AI)
  expect(note()).toBe(CONNECT_AI)
  expect(bar().querySelector('[role="status"]')!.className).not.toContain('sr-only')
  expect(button('Set up')).toBeDefined()
})

test('what it says goes once the user types, and Shift+Enter is only a new line', () => {
  render([home])
  type('One')
  key(box()!, 'Enter', { shiftKey: true })
  expect(sent).toEqual([])
  key(box()!, 'Enter')
  expect(note()).toBe('Sent to Home')
  type('Two')
  expect(note()).toBe('')
})

test('a running space queues it, and offline it says it goes later', () => {
  render([space('Blog', { status: 'running' })])
  type('Next')
  key(box()!, 'Enter')
  expect(note()).toBe('Queued in Blog')
  onLine = false
  render([space('Blog')])
  type('Later')
  key(box()!, 'Enter')
  expect(note()).toBe('Goes to Blog when you’re back online')
  expect(texts()).toEqual([['blog', 'Next'], ['blog', 'Later']])
})

test('with the core away nothing goes, and the text stays', () => {
  render([home], { connected: false })
  type('Hold on')
  key(box()!, 'Enter')
  expect(sent).toEqual([])
  expect(box()!.value).toBe('Hold on')
  expect(note()).toBe(CANT_SEND_YET)
})

test('the space typed to holds when another becomes the default, and after sending it’s back on the default', () => {
  render([space('Blog'), space('Shop')])
  type('For the blog')
  render([home, space('Blog'), space('Shop')])
  expect(box()!.getAttribute('aria-label')).toBe('Message Blog')
  key(box()!, 'Enter')
  expect(texts()).toEqual([['blog', 'For the blog']])
  expect(box()!.getAttribute('aria-label')).toBe('Message Home')
})

test('it starts on the main chat whatever it’s called and wherever it stands, else on the first space', () => {
  const wrote = (day: number) => ({ wroteAt: `2026-01-0${day}T00:00:00.000Z` })
  render([space('Shop', wrote(3)), space('Blog', wrote(2)), space('General', { id: 'main', ...wrote(1) })])
  expect(box()!.getAttribute('aria-label')).toBe('Message General')
  render([space('Shop', wrote(3)), space('Blog', wrote(2))])
  expect(box()!.getAttribute('aria-label')).toBe('Message Shop')
  render([space('Shop', wrote(3)), space('Blog', { pinned: true })])
  expect(box()!.getAttribute('aria-label')).toBe('Message Blog')
})

test('at launch an empty box is on the default, and one with words still on their space', async () => {
  const launch = async (draft: string) => {
    localStorage.setItem('kothar.inboxTo', JSON.stringify({ id: 'blog', name: 'Blog' }))
    localStorage.setItem('kothar.drafts', JSON.stringify({ [INBOX_TARGET]: draft }))
    vi.resetModules()
    const { useInboxTo } = await import('./inbox-to.ts')
    let to: unknown
    const Probe = () => ((to = useInboxTo()), null)
    show(<Probe />)
    return to
  }
  expect(await launch('')).toBeUndefined()
  expect(await launch('For the blog')).toEqual({ id: 'blog', name: 'Blog' })
})

test('the picker has Home, each space and New space, no subagents; a pick keeps the text', async () => {
  render([home, space('Blog'), space('Helper', { parentId: 'blog' })])
  type('Hello')
  expect(openPicker().map(named)).toEqual(['Home', 'Blog', 'New space…'])
  key(document.activeElement!, 'Escape')
  await pick('Blog')
  expect(box()!.value).toBe('Hello')
  key(box()!, 'Enter')
  expect(texts()).toEqual([['blog', 'Hello']])
})

test('New space… opens its dialog and keeps the text and the space', async () => {
  render([home, space('Blog')])
  type('Hello')
  await pick('New space…')
  expect(made).toBe(1)
  expect(box()!.value).toBe('Hello')
  expect(picker()!.textContent).toBe('Home')
})

test('two spaces of one name are told apart', () => {
  render([space('App', { id: 'a', folders: ['/code/web'] }), space('App', { id: 'b' })])
  expect(openPicker().map(named)).toEqual(['App · web', expect.stringMatching(/^App · \D*1/), 'New space…'])
})

test('its space deleted meanwhile: it says so, sends nowhere, and takes another', async () => {
  render([home, space('Blog')])
  await pick('Blog')
  type('For the blog')
  render([home])
  expect(note()).toBe('Blog is gone. Choose another space.')
  expect(picker()!.textContent).toBe('Choose a space')
  expect(button('Send')!.hasAttribute('disabled') || button('Send')!.getAttribute('aria-disabled') === 'true').toBe(true)
  key(box()!, 'Enter')
  expect(sent).toEqual([])
  expect(document.activeElement).toBe(picker())
  expect(box()!.value).toBe('For the blog')
  await pick('Home')
  expect(note()).toBe('')
  key(box()!, 'Enter')
  expect(texts()).toEqual([['main', 'For the blog']])
})

test('before the list of spaces is in, a missing one is not called gone', () => {
  setInboxTo({ id: 'blog', name: 'Blog' })
  render([], { loaded: false })
  expect(note()).toBe('')
  expect(picker()!.textContent).toBe('Blog')
})

test('its draft is its own: apart from the chat’s, and there again after a reload', () => {
  saveDraft('main', 'In the chat')
  render([home])
  expect(box()!.value).toBe('')
  type('In the Inbox')
  show(null)
  render([home])
  expect(box()!.value).toBe('In the Inbox')
  expect(draftOf('main')).toBe('In the chat')
})

test('a refused message comes back in the box, set to its space', () => {
  render([home, space('Blog')])
  type('Hello')
  key(box()!, 'Enter')
  const [message] = sent as { chatId: string; id: string; text: string }[]
  act(() => offerDraft(refusedBox(message!), message!.text))
  expect(box()!.value).toBe('Hello')
  expect(box()!.getAttribute('aria-label')).toBe('Message Home')
  expect(note()).toBe('')
  // Sent from the chat itself, or with other words in the Inbox's box for another space: the chat's own box has it.
  expect(refusedBox({ chatId: 'main', id: 'abc' })).toBe('main')
  expect(refusedBox({ chatId: 'blog', id: 'inbox-1' })).toBe('blog')
})

test('a command of Kothar’s own is not sent as text', async () => {
  render([home])
  type('/plan delete it all')
  await vi.waitFor(() => key(box()!, 'Enter'))
  expect(sent).toEqual([])
  expect(note()).toBe('/plan works in the chat’s own message box.')
  expect(box()!.value).toBe('/plan delete it all')
})

test('an engine that is signed out says so, and keeps the text', () => {
  show(
    <EngineBlockContext value={() => ({ name: 'Claude Code', state: 'signedOut' })}>
      <InboxList {...props([home])} />
    </EngineBlockContext>,
  )
  type('Hello')
  key(box()!, 'Enter')
  expect(sent).toEqual([])
  expect(note()).toBe('Claude Code isn’t signed in. Your message stays here.')
})

test('with no AI it says so before anything is sent; Set up and Send both open setup, and the text stays', () => {
  let setups = 0
  const list = (words: string | undefined, over = {}) =>
    show(
      <NeedsAiContext value={{ words, setUp: () => setups++ }}>
        <InboxList {...props([home, replied('Website')], over)} />
      </NeedsAiContext>,
    )
  list(CONNECT_AI)
  expect(note()).toBe('Connect an AI to start.')
  act(() => button('Set up')!.click())
  expect(setups).toBe(1)
  type('Plan my week')
  key(box()!, 'Enter')
  expect(setups).toBe(2)
  // A reply's Send does the same.
  if (!document.querySelector('[data-reply-box]')) act(() => document.querySelector<HTMLElement>('[data-inbox-row]')!.click())
  const reply = document.querySelector<HTMLTextAreaElement>('[data-reply-box]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reply, 'Go on')
    reply.dispatchEvent(new Event('input', { bubbles: true }))
  })
  key(reply, 'Enter')
  expect(setups).toBe(3)
  expect(reply.value).toBe('Go on')
  expect(texts()).toEqual([])
  expect(box()!.value).toBe('Plan my week')
  // Lost the connection: that's why nothing goes now. An AI connected: it goes.
  list(CONNECT_AI, { connected: false })
  expect(button('Set up')).toBeUndefined()
  list(undefined)
  expect(note()).toBe('')
  key(box()!, 'Enter')
  expect(texts()).toEqual([['main', 'Plan my week']])
})

test('pasted or dropped pictures are declined, with the text kept', () => {
  render([home])
  type('Look at')
  const files = { types: ['Files'], files: [new File([''], 'a.png')] }
  const paste = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: files })
  act(() => void box()!.dispatchEvent(paste))
  expect(paste.defaultPrevented).toBe(true)
  expect(note()).toBe('Pictures and files go in the chat itself. Your text stays here.')
  type('Look at this')
  expect(note()).toBe('')
  act(() => void document.querySelector('[data-inbox]')!.dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: files })))
  expect(note()).toContain('Pictures and files')
  expect(box()!.value).toBe('Look at this')
})

test('it’s over the rows, and a reply’s box open under it leaves it as it is', () => {
  // The message box is on Payments, so Website's answer has a box of its own.
  render([{ ...asks('Payments'), pinned: true }, replied('Website')])
  expect(bar().compareDocumentPosition(document.querySelector('[data-inbox-rows]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  type('Unsent')
  act(() => [...document.querySelectorAll<HTMLElement>('[data-inbox-row]')].at(-1)!.click())
  expect(document.querySelector('[data-reply-box]')).not.toBeNull()
  expect(box()!.value).toBe('Unsent')
})

test('a busy space says what sending does, before it’s sent; an idle one says nothing', () => {
  const line = () => document.getElementById(box()!.getAttribute('aria-describedby')!)!.textContent
  render([home])
  expect(line()).toBe('')
  render([{ ...home, status: 'running' }])
  expect(line()).toBe('Home is busy. This waits its turn.')
  // Read with the box, but not called out each time a space starts or ends.
  expect(note()).toBe('')
  render([{ ...home, status: 'running', steers: true }])
  expect(line()).toBe('Home is working. It will read this next.')
  // Why it can't go comes first, until the next letter.
  type('/plan it')
  key(box()!, 'Enter')
  expect(line()).toBe('/plan works in the chat’s own message box.Open chat')
  type('More')
  expect(line()).toBe('Home is working. It will read this next.')
})

test('a space that waits says on what, and what a message does then', () => {
  const line = () => document.getElementById(box()!.getAttribute('aria-describedby')!)!.textContent
  const says = (over: Partial<ChatView>) => {
    render([{ ...home, status: 'waiting', ...over }])
    return line()
  }
  const { items } = asks('x')
  const question = [{ kind: 'question' as const, requestId: 'q', questions: [{ question: 'Which?', header: 'Which', options: [{ label: 'One' }, { label: 'Two' }], multiSelect: false }], outcome: 'pending' as const }] as unknown as ChatView['items']
  const wait = (extension: string, goesOn = false) => ({ waits: [{ extension, text: 'Waiting', buttons: [], ...(goesOn && { goesOn: true as const }) }] })
  // With the turn, once the card is answered; the engine that takes nothing mid-turn has it after.
  expect(says({ items, steers: true })).toBe('Answer Home below first. It reads this after.')
  expect(says({ items: question, steers: true })).toBe('Answer Home below first. It reads this after.')
  expect(says({ items })).toBe('Home is waiting on you below. This goes after that.')
  // These a message ends.
  expect(says(wait('plan'))).toBe('Home is waiting on you below. This goes as your answer.')
  expect(says(wait('reconnect', true))).toBe('Home is paused. This goes now and ends the pause.')
  expect(says(wait('reconnect'))).toBe('Home is waiting for the connection. This goes now instead.')
  expect(says({ ...wait('reconnect'), items: [{ kind: 'error', text: 'Overloaded', errorKind: 'overloaded' }] as ChatView['items'] })).toBe('Home’s AI is having trouble. This goes now instead.')
  expect(says({ status: 'stopping', steers: true })).toBe('Home is stopping. This goes once it’s stopped.')
  // Its subagents at work, it's free itself: a message starts at once.
  render([home, space('Helper', { parentId: 'main', worker: true, status: 'running' })])
  expect(line()).toBe('')
  onLine = false
  act(() => void window.dispatchEvent(new Event('offline')))
  expect(says({ items, steers: true })).toBe('You’re offline. This goes to Home when you’re back.')
})

test('a message that ends a pause is said to be sent, not queued', () => {
  render([{ ...home, status: 'waiting', waits: [{ extension: 'reconnect', text: 'Paused', buttons: [], goesOn: true }] }])
  type('Go on')
  key(box()!, 'Enter')
  expect(note()).toBe('Sent to Home')
})

test('a lone reply opens by itself, but one that comes in while the user writes stays closed; an approval still opens', () => {
  const row = () => document.querySelector('[data-inbox-row]')!
  render([home, replied('Website')])
  expect(document.querySelector('[data-reply-box]')).not.toBeNull()
  show(null)
  render([home])
  type('Half')
  const website = replied('Website')
  render([home, website])
  expect(row().getAttribute('aria-expanded')).toBe('false')
  // Nor does it open later, under someone who has moved on.
  type('')
  render([{ ...home }, website])
  expect(row().getAttribute('aria-expanded')).toBe('false')
  type('Half')
  render([home, asks('Website')])
  expect(row().getAttribute('aria-expanded')).toBe('true')
})

test('a card that comes while the user types leaves the box alone, and its Always allow answers from here', () => {
  const alwaysMessage = { chatId: 'blog', name: 'Blog' }
  const ask = { kind: 'permission' as const, requestId: 'r1', name: 'Send a message to "Blog"', toolKind: 'other' as const, summary: 'Hi', input: {}, outcome: 'pending' as const, buttons: { allow: 'Send message', deny: 'Don’t send' }, alwaysMessage }
  render([home, space('Shop')])
  type('Half a thought')
  render([home, space('Shop', { status: 'waiting', items: [ask] })])
  expect(document.activeElement).toBe(box())
  expect(box()!.value).toBe('Half a thought')
  const card = document.querySelector('[data-request="r1"]')!
  act(() => card.querySelector<HTMLButtonElement>('[data-always-message]')!.click())
  expect(sent).toEqual([{ type: 'permission.respond', chatId: 'shop', requestId: 'r1', allow: true, always: true }])
  expect(box()!.value).toBe('Half a thought')
})

test('↓ goes from the end of the box to the first row and ↑ back; Esc steps out too, words or not', async () => {
  // As the late list sees it: another test loads its code afresh.
  const { showInbox } = await import('./inbox-shown.ts')
  showInbox(false)
  showInbox(true)
  show(<InboxView {...props([replied('Website'), replied('Shop')])} lost={false} sidebarOpen toggleSidebar={() => {}} columnPx={800} />)
  // The list loads late.
  await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-inbox-row]')))
  const [first] = document.querySelectorAll<HTMLElement>('[data-inbox-row]')
  key(first!, 'ArrowUp')
  expect(document.activeElement).toBe(box())
  key(box()!, 'ArrowDown')
  expect(document.activeElement).toBe(first)
  type('Words')
  box()!.setSelectionRange(2, 2)
  key(box()!, 'ArrowDown')
  expect(document.activeElement).toBe(box())
  box()!.setSelectionRange(5, 5)
  key(box()!, 'ArrowDown')
  expect(document.activeElement).toBe(first)
  act(() => box()!.focus())
  key(box()!, 'Escape')
  expect(document.activeElement).toBe(first)
  type('')
  key(box()!, 'Escape')
  expect(document.activeElement).toBe(first)
  expect(inboxShown()).toBe(true)
})

test('with no rows, opening the Inbox puts the cursor in the box; with some, on the first', () => {
  render([home])
  expect(document.activeElement).toBe(box())
  show(null)
  render([asks('Website')])
  expect(document.activeElement).toBe(document.querySelector('[data-inbox-row]'))
})

const frames = () => act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
/** A window opening on it, with its code afresh; `before` runs in it just before. What has the cursor then. */
const launch = async (chats = [asks('Website')], before?: () => Promise<void>) => {
  show(null)
  ;(document.activeElement as HTMLElement).blur()
  vi.resetModules()
  await before?.()
  const { InboxList } = await import('./inbox-list.tsx')
  show(<InboxList {...props(chats)} />)
  await frames()
  return document.activeElement
}
const replyBox = () => document.querySelector<HTMLTextAreaElement>('[data-reply-box]')

test('a window that opens on it has the cursor in the box, whatever waits; not by touch, nor under a dialog', async () => {
  expect(await launch()).toBe(box())
  const dialog = document.body.appendChild(document.createElement('div'))
  dialog.setAttribute('role', 'dialog')
  expect(await launch()).toBe(document.body)
  dialog.remove()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: /coarse/.test(query), addEventListener() {}, removeEventListener() {} }))
  expect(await launch()).toBe(document.body)
  expect(await launch([home, replied('Website')])).toBe(document.body)
  vi.unstubAllGlobals()
})

test('with another space’s reply open, a window that opens on it has the cursor in that reply’s box, and what’s typed goes there', async () => {
  expect(await launch([home, replied('Website')])).toBe(replyBox())
  expect(box()!.getAttribute('aria-label')).toBe('Message Home')
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(replyBox(), 'Saturday please')
    replyBox()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  key(document.activeElement!, 'Enter')
  expect(texts()).toEqual([['website', 'Saturday please']])
  // The box’s own space's, or an approval open over the replies: as with none.
  expect(await launch([{ ...replied('Home'), id: 'main' }])).toBe(box())
  expect(replyBox()).toBeNull()
  expect(await launch([home, asks('Shop'), replied('Website')])).toBe(box())
})

test('what’s in the message box already keeps the cursor there: a draft, or words typed under the intro', async () => {
  saveDraft(INBOX_TARGET, 'Half a thought')
  expect(await launch([home, replied('Website')])).toBe(box())
  expect(replyBox()).not.toBeNull()
  resetDraftsForTests()
  const early = (...keys: string[]) => async () => {
    const { earlyKeysLapse, keepEarlyKeys } = await import('./early-keys.ts')
    keepEarlyKeys()
    for (const name of keys) window.dispatchEvent(new KeyboardEvent('keydown', { key: name }))
    earlyKeysLapse()
  }
  expect(await launch([home, replied('Website')], early('H', 'i'))).toBe(box())
  expect(box()!.value).toBe('Hi')
  // That window's own drafts: saved a moment later, they'd be the next test's.
  ;(await import('./drafts.ts')).resetDraftsForTests()
})

test('coming to it, the cursor is in the open reply’s box, after its draft; with words waiting in the message box, on the row', async () => {
  const chats = [home, replied('Website')]
  saveDraft('website', 'Satur')
  render(chats)
  await frames()
  expect(document.activeElement).toBe(replyBox())
  expect(replyBox()!.selectionStart).toBe(5)
  show(null)
  saveDraft(INBOX_TARGET, 'Half a thought')
  render(chats)
  await frames()
  expect(document.activeElement).toBe(document.querySelector('[data-inbox-row]'))
})

test('the cursor waits for the spaces, and then for nobody already in a box', async () => {
  // An ask another test left waiting ends with a newer one.
  wantComposerFocus('nobody')
  const chats = [home, replied('Website')]
  render([], { loaded: false })
  await frames()
  expect(document.activeElement).toBe(document.body)
  render(chats)
  await frames()
  expect(document.activeElement).toBe(replyBox())
  show(null)
  render([], { loaded: false })
  act(() => box()!.focus())
  render(chats)
  await frames()
  expect(document.activeElement).toBe(box())
})

test('another space’s reply coming in doesn’t open under the cursor in the message box, where its answer would go to General; focus never moves', async () => {
  const row = () => document.querySelector('[data-inbox-row]')!
  render([home])
  await frames()
  expect(document.activeElement).toBe(box())
  const website = replied('Website')
  render([home, website])
  await frames()
  expect([row().getAttribute('aria-expanded'), document.activeElement]).toEqual(['false', box()])
  // Nor later, by itself.
  act(() => box()!.blur())
  render([{ ...home }, website])
  expect(row().getAttribute('aria-expanded')).toBe('false')
  // With nothing focused it opens, and takes no focus.
  show(null)
  render([home])
  act(() => box()!.blur())
  render([home, website])
  await frames()
  expect([row().getAttribute('aria-expanded'), document.activeElement]).toEqual(['true', document.body])
  // The box’s own space's is answered in it.
  show(null)
  render([home])
  act(() => box()!.focus())
  render([{ ...replied('Home'), id: 'main' }])
  expect(row().getAttribute('aria-expanded')).toBe('true')
  expect(box()!.getAttribute('aria-label')).toBe('Reply to Home')
})

test('with no spaces it leads to making one, with the text kept', () => {
  render([])
  expect(picker()).toBeNull()
  type('My first')
  key(box()!, 'Enter')
  expect(made).toBe(1)
  expect(sent).toEqual([])
  expect(box()!.value).toBe('My first')
  act(() => button('New space…')!.click())
  expect(made).toBe(2)
})
