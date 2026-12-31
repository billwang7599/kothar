// @vitest-environment jsdom
// An extension's extra download in the window: the question after turning it on, the Inbox's quiet mark, and its card.
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig, MotionGlobalConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ExtensionInfo, SetupNotice, SetupState } from '@kothar/core/shared'
import { setToastSink, Toasts, type ToastRequest } from './controls.tsx'
import { FOLDED_MS, InboxList } from './inbox-list.tsx'
import { showInbox, useInboxShown } from './inbox-shown.ts'
import { InboxAnnouncer } from './inbox-view.tsx'
import { inboxLabel, setWaiting } from './inbox.ts'
import { LeftSidebar } from './left-sidebar.tsx'
import { setupQuestion, setupUnseen } from './setup-notice.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
MotionGlobalConfig.skipAnimations = true

const extension = (id: string, setupNotice?: Partial<SetupNotice>, setup: Partial<SetupState> = {}): ExtensionInfo =>
  ({
    id,
    name: id[0]!.toUpperCase() + id.slice(1),
    description: '',
    enabled: true,
    settings: [],
    values: {},
    setup: { description: `For videos: ${id}-dl.`, summary: `${id}-dl, about 40 MB`, status: 'missing', ...setup },
    ...(setupNotice && { setupNotice: { why: 'missing', line: `Needs ${id}-dl, about 40 MB`, ...setupNotice } }),
  }) as ExtensionInfo
const waiting = (id: string): ChatView => ({
  id,
  name: id,
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'waiting',
  items: [{ kind: 'permission', requestId: 'r1', name: 'Bash', toolKind: 'shell', summary: 'ls -la', input: {}, outcome: 'pending' }],
  draft: '',
  queue: [],
})

let root: Root
let host: HTMLElement
let sent: ClientMessage[]
beforeEach(() => {
  showInbox(false)
  sent = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setToastSink()
  setWaiting(0)
  vi.useRealTimers()
})

const send = (m: ClientMessage) => void sent.push(m)
const draw = (node: React.ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
// The main area: the list while the Inbox shows.
const Main = (props: ComponentProps<typeof InboxList>) => (useInboxShown() ? <InboxList {...props} /> : null)
const inbox = (extensions: ExtensionInfo[], chats: ChatView[] = [], connected = true) =>
  draw(<Main loaded newSpace={() => {}} chats={chats} extensions={extensions} connected={connected} send={send} select={() => {}} />)
const openInbox = () => act(() => showInbox(true))
const list = () => document.querySelector<HTMLElement>('[data-inbox]')!
const button = (name: string, within: ParentNode = document) => [...within.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)
const press = (name: string) => act(() => button(name, list())!.click())

test('the question names what it needs, waits for an answer, and Download says where its progress is', () => {
  vi.useFakeTimers()
  const toasts: ToastRequest[] = []
  setToastSink((toast) => toasts.push(toast))
  const extensions = [extension('other', { unseen: true }), extension('clips', { ask: true, unseen: true })]
  const dismiss = vi.fn()
  const show = () => {
    const question = setupQuestion(extensions, send)
    draw(<Toasts toasts={question ? [question] : []} dismiss={dismiss} />)
  }
  show()
  const stack = document.querySelector('[data-toasts]')!
  expect(stack.textContent).toContain('Clips also needs clips-dl, about 40 MB')
  expect([...stack.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Download', 'Not now'])
  act(() => void vi.advanceTimersByTime(10 * 60_000))
  expect(dismiss).not.toHaveBeenCalled()
  act(() => button('Not now', stack)!.click())
  act(() => button('Download', stack)!.click())
  expect(sent).toEqual([
    { type: 'extension.setup.notNow', extensionId: 'clips' },
    { type: 'extension.install', extensionId: 'clips' },
  ])
  expect(toasts).toMatchObject([{ message: 'Downloading what Clips needs', action: { label: 'Show progress' } }])
})

test('without short words of its own, the question shows the extension’s description', () => {
  expect(setupQuestion([extension('clips', { ask: true }, { summary: undefined })], send)).toMatchObject({
    message: 'Clips also needs an extra download',
    detail: 'For videos: clips-dl.',
  })
  expect(setupQuestion([extension('clips', { unseen: true })], send)).toBeUndefined()
})

test('an unseen card is a quiet mark on the Inbox’s row, never part of its count', () => {
  expect(setupUnseen([extension('clips', { unseen: true })])).toBe(true)
  expect(setupUnseen([extension('clips', {}), extension('ready')])).toBe(false)
  const row = () => document.querySelector<HTMLElement>('[data-nav-row="inbox"]')!
  setWaiting(0, true)
  draw(<LeftSidebar panels={[]} nav={(launchers) => <nav>{launchers}</nav>} footer={null} />)
  expect(row().querySelector('[data-mark]')).not.toBeNull()
  expect(row().querySelector('[data-badge]')).toBeNull()
  expect(row().getAttribute('aria-label')).toBe('Home, an extension needs a download')
  act(() => setWaiting(2, true))
  expect(row().querySelector('[data-mark]')).toBeNull()
  expect(row().querySelector('[data-badge]')!.textContent).toBe('2')
  expect(inboxLabel(2, true)).toBe('Home, 2 waiting, an extension needs a download')
})

test('a screen reader hears of a new one, and nothing when it goes', () => {
  const said = () => document.querySelector('[data-inbox-announcer]')!.textContent
  draw(<InboxAnnouncer count={0} mark={false} />)
  expect(said()).toBe('')
  draw(<InboxAnnouncer count={0} mark />)
  expect(said()).toBe('Home, an extension needs a download')
  draw(<InboxAnnouncer count={1} mark />)
  expect(said()).toContain('1 thing needs you')
  draw(<InboxAnnouncer count={1} mark={false} />)
  expect(said()).toContain('1 thing needs you')
})

test('extensions’ cards sit in a group of their own below what agents wait on, and opening it marks them seen', () => {
  inbox([extension('clips', { unseen: true }), extension('ready'), extension('sounds', {})], [waiting('Payments')])
  expect(sent).toEqual([])
  openInbox()
  expect([...list().querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Needs you', 'Extensions'])
  expect([...list().querySelectorAll('[data-inbox-group="Extensions"] [data-inbox-head]')].map((h) => h.textContent)).toEqual(['Clips', 'Sounds'])
  expect(sent).toEqual([{ type: 'extension.setup.seen', extensionId: 'clips' }])
  // The one card an agent waits on is the one that shows open.
  const rows = [...list().querySelectorAll<HTMLElement>('[data-inbox-row]')]
  expect(rows.map((r) => r.getAttribute('aria-expanded'))).toEqual(['true', 'false', 'false'])
  // The arrows go through both groups.
  act(() => rows[0]!.focus())
  act(() => void rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  expect(document.activeElement).toBe(rows[1])
})

test('a card is said seen once however often the list draws, and again after a lost connection or once it’s new again', async () => {
  const seen = { type: 'extension.setup.seen', extensionId: 'clips' }
  const unseen = [extension('clips', { unseen: true })]
  // The sphere can't be drawn here, so the list draws twice at once when its code is already in.
  await import('./inbox-sphere.tsx')
  inbox(unseen)
  openInbox()
  await act(async () => {})
  inbox([...unseen])
  expect(sent).toEqual([seen])
  inbox(unseen, [], false)
  expect(sent).toEqual([seen])
  inbox(unseen)
  expect(sent).toEqual([seen, seen])
  inbox([extension('clips', {})])
  inbox(unseen)
  expect(sent).toEqual([seen, seen, seen])
})

test('a lone card is open with both answers, and offline neither can be pressed', () => {
  inbox([extension('clips', { needed: 'An agent tried to read a video.' })])
  openInbox()
  expect(list().textContent).not.toContain('Nothing needs you.')
  expect(list().textContent).toContain('Needs clips-dl, about 40 MB')
  expect(list().textContent).toContain('An agent tried to read a video.')
  press('Not now')
  press('Download')
  expect(sent.map((m) => m.type)).toEqual(['extension.setup.notNow', 'extension.install'])
  inbox([extension('clips', {})], [], false)
  expect(button('Download', list())!.disabled).toBe(true)
  expect(button('Not now', list())!.disabled).toBe(true)
})

test('it downloads in place: progress, Cancel on the same button, then Ready', () => {
  vi.useFakeTimers()
  inbox([extension('clips', {})])
  openInbox()
  const download = button('Download', list())!
  download.focus()
  inbox([extension('clips', {}, { status: 'installing', progress: 0.42, progressText: 'Downloading clips-dl: 17 MB of 40 MB' })])
  const bar = list().querySelector('[role="progressbar"]')!
  expect(bar.getAttribute('aria-valuenow')).toBe('42')
  expect(list().querySelector('[data-inbox-row]')!.textContent).toContain('42%')
  expect(list().textContent).toContain('Downloading clips-dl: 17 MB of 40 MB')
  expect(document.activeElement).toBe(button('Cancel', list()))
  expect(button('Not now', list())).toBeUndefined()
  // A double-click on Download doesn't cancel what its first click started.
  act(() => void download.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 })))
  expect(sent).toEqual([])
  press('Cancel')
  expect(sent).toEqual([{ type: 'extension.cancelInstall', extensionId: 'clips' }])
  inbox([extension('clips', undefined, { status: 'ready' })])
  expect(list().querySelector('[data-inbox-folded]')!.textContent).toBe('ReadyClips')
  act(() => void vi.advanceTimersByTime(FOLDED_MS + 50))
  expect(list().querySelector('[data-inbox-rows]')).toBeNull()
})

test('a failed download says why, with Try again', () => {
  inbox([extension('clips', { failed: true }, { error: 'The disk is full' })])
  openInbox()
  expect(list().querySelector('[data-inbox-rows] [role="status"]')!.textContent).toBe('The disk is full')
  press('Try again')
  expect(sent).toEqual([{ type: 'extension.install', extensionId: 'clips' }])
})

test('one that may be out of date says so, with Update, and folds as ready or hidden', () => {
  const stale = (setup: Partial<SetupState> = {}, notice: Partial<SetupNotice> = {}) =>
    extension('clips', { why: 'outdated', line: 'clips-dl may be out of date', needed: 'YouTube refused it.', ...notice }, { status: 'ready', ...setup })
  inbox([stale()])
  openInbox()
  expect(list().querySelector('[data-inbox-line]')!.textContent).toBe('clips-dl may be out of date')
  expect(list().textContent).toContain('YouTube refused it.')
  expect(list().textContent).toContain('A newer version may fix it.')
  press('Update')
  expect(sent).toEqual([{ type: 'extension.install', extensionId: 'clips' }])
  inbox([stale({ status: 'installing' })])
  expect(list().querySelector('[data-inbox-line]')!.textContent).toBe('Updating… ')
  inbox([stale({ error: 'GitHub is down' }, { failed: true })])
  expect(list().querySelector('[data-inbox-rows] [role="status"]')!.textContent).toBe('GitHub is down')
  inbox([stale({ status: 'installing' })])
  inbox([extension('clips', undefined, { status: 'ready' })])
  expect(list().querySelector('[data-inbox-folded]')!.textContent).toBe('ReadyClips')
  inbox([stale()])
  inbox([extension('clips', undefined, { status: 'ready' })])
  expect(list().querySelector('[data-inbox-folded]')!.textContent).toBe('Hidden until it’s neededClips')
})

test('Not now folds to a line that says when it comes back; turned off, it just goes', () => {
  inbox([extension('clips', {}), extension('sounds', {})])
  openInbox()
  inbox([extension('clips'), { ...extension('sounds'), enabled: false }])
  expect([...list().querySelectorAll('[data-inbox-folded]')].map((f) => f.textContent)).toEqual(['Hidden until it’s neededClips'])
})
