// @vitest-environment jsdom
// The sphere in the Inbox: its dots say what the rows say, each finds the other, and it's there only while the Inbox is.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage } from '@kothar/core/shared'
import { saveDraft } from './drafts.ts'
import { sphereSpaces } from './inbox-cards.ts'
import { InboxList } from './inbox-list.tsx'
import { inboxShown, showInbox, useInboxShown } from './inbox-shown.ts'
import { INBOX_TARGET, inboxEntries, inboxReplies } from './inbox.ts'
import { createSphere, type Sphere, type SphereSpace } from './sphere-field.ts'
import type { ChatView } from './state.ts'

vi.mock('./sphere-field.ts', async (load) => ({ ...(await load<typeof import('./sphere-field.ts')>()), createSphere: vi.fn() }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const left = vi.fn()
const sphere = { mount: vi.fn(() => left), show: vi.fn(), label: vi.fn(), pointer: vi.fn(), at: vi.fn() } satisfies Sphere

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
const finished = (id: string, over: Partial<ChatView> = {}) => chat(id, { doneAt: '2026-01-02T00:01:00.000Z', lastTurn: { asked: 'x', answer: 'Done.' }, ...over })
const asks = (id: string, over: Partial<ChatView> = {}) =>
  chat(id, { status: 'waiting', items: [{ kind: 'permission', requestId: `r-${id}`, name: 'Bash', toolKind: 'shell', summary: 'ls', input: {}, outcome: 'pending' }], ...over })
const runs = (id: string, over: Partial<ChatView> = {}) => chat(id, { status: 'running', ...over })
const under = (parentId: string) => ({ parentId, worker: true })

let root: Root
let picked: string[]
let sent: ClientMessage[]
const props = (chats: ChatView[]) => ({ chats, loaded: true, newSpace: () => {}, extensions: [], connected: true, send: (m: ClientMessage) => void sent.push(m), select: (id: string) => void (showInbox(false), picked.push(id)) })
// The main area: the list while the Inbox shows.
const Main = (p: ReturnType<typeof props>) => (useInboxShown() ? <main data-inbox-view><button type="button">Sidebar</button><InboxList {...p} /></main> : null)
const render = (chats: ChatView[]) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>
            <Main {...props(chats)} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
const view = () => document.querySelector<HTMLElement>('[data-inbox-view]')!
const ball = () => view().querySelector<HTMLElement>('[data-inbox-sphere]')
const face = () => view().querySelector<HTMLElement>('[data-inbox-face]')
const line = () => view().querySelector('[data-inbox-line-of-spaces]')!.textContent
const rows = (id: string) => [...view().querySelectorAll<HTMLElement>(`[data-inbox-of="${id}"] [data-inbox-row]`)]
const openWith = async (chats: ChatView[]) => {
  render(chats)
  act(() => showInbox(true))
  // Its code comes late the first time.
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(ball()).toBeTruthy()
  })
}
/** What the ball was last told: the spaces, and the one pointed at. */
const shown = () => sphere.show.mock.lastCall as unknown as [SphereSpace[], string | undefined]
const point = (at: Element, type: string, pointerType = 'mouse') =>
  act(() => void at.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true }), { pointerType })))

beforeEach(() => {
  vi.mocked(createSphere).mockReturnValue(sphere)
  localStorage.clear()
  showInbox(false)
  picked = []
  sent = []
  document.body.innerHTML = '<div></div>'
  root = createRoot(document.querySelector('div')!)
})
afterEach(() => {
  act(() => root.unmount())
  act(() => showInbox(false))
  vi.clearAllMocks()
})

const states = (chats: ChatView[]) => {
  const now = sphereSpaces(chats, inboxEntries(chats), inboxReplies(chats))
  return Object.fromEntries(now.map((s) => [s.id, s.state]))
}

test('a dot shows the first that holds: needs you, a reply, running, idle', () => {
  expect(states([asks('a'), finished('b'), runs('c'), chat('d')])).toEqual({ a: 'needs', b: 'reply', c: 'running', d: 'idle' })
  // Needs you wins over an unseen reply and over a subagent at work.
  expect(states([finished('a', { status: 'waiting', items: asks('a').items }), runs('w', under('a'))])).toEqual({ a: 'needs' })
  // A reply whose row stays open while its space works again.
  const again = [finished('a', { status: 'running' })]
  expect(sphereSpaces(again, [], inboxReplies(again, undefined, 'a'))).toMatchObject([{ state: 'reply' }])
})

test('a space takes its subagents’ state, however deep; an extension’s quiet helper isn’t its work', () => {
  expect(states([chat('a'), chat('w', under('a')), runs('v', under('w'))])).toEqual({ a: 'running' })
  expect(states([chat('a'), asks('w', under('a'))])).toEqual({ a: 'needs' })
  expect(states([chat('a'), runs('w', { ...under('a'), quiet: true })])).toEqual({ a: 'idle' })
})

test('archived spaces have no dot, as they have no card; Home has one', () => {
  expect(states([asks('a', { archived: true }), chat('main', { extension: 'home' })])).toEqual({ main: 'idle' })
})

test('dots, rows and the line agree with 0, 1, 5 and 50 spaces', async () => {
  const kinds = [asks, finished, runs, chat, finished]
  await openWith([])
  for (const n of [0, 1, 5, 50]) {
    render(Array.from({ length: n }, (_, i) => kinds[i % 5]!(`s${n}-${i}`)))
    const [dots] = shown()
    expect(dots).toHaveLength(n)
    const withRow = new Set([...view().querySelectorAll<HTMLElement>('[data-inbox-of]')].map((r) => r.dataset.inboxOf))
    expect(new Set(dots.filter((d) => d.state === 'needs' || d.state === 'reply').map((d) => d.id))).toEqual(withRow)
  }
  expect(line()).toBe('10 running, 10 need you, 20 replies')
  render([])
  expect(line()).toBe('No spaces yet')
})

test('large with nothing waiting, small above the list, and the same ball in both', async () => {
  await openWith([runs('a')])
  const before = ball()
  expect(face()!.dataset.inboxFace).toBe('large')
  expect(view().querySelector('[data-inbox-rows]')).toBeNull()
  render([finished('a')])
  expect(face()!.dataset.inboxFace).toBe('small')
  expect(ball()).toBe(before)
  expect(face()!.compareDocumentPosition(view().querySelector('[data-inbox-rows]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('it keeps its size while the user writes under it, so the box stays where it is, and changes once that’s sent', async () => {
  await openWith([runs('a')])
  saveDraft(INBOX_TARGET, 'Half a thought')
  render([finished('a')])
  expect(face()!.dataset.inboxFace).toBe('large')
  expect(rows('a')).toHaveLength(1)
  saveDraft(INBOX_TARGET, '')
  render([finished('a'), chat('b')])
  expect(face()!.dataset.inboxFace).toBe('small')
})

test('its line is plain text, and not a live region', async () => {
  await openWith([runs('a'), chat('b')])
  const text = view().querySelector('[data-inbox-line-of-spaces]')!
  expect(text.textContent).toBe('1 running')
  expect(text.closest('[aria-hidden], [aria-live], [role="status"]')).toBeNull()
  expect(ball()!.getAttribute('aria-hidden')).toBe('true')
})

test('pointing at a dot names it and lights every row of its space, and no other', async () => {
  await openWith([asks('a'), asks('w', under('a')), finished('b')])
  sphere.at.mockReturnValue('a')
  point(ball()!, 'pointermove')
  expect(shown()[1]).toBe('a')
  expect(ball()!.textContent).toContain('needs you')
  expect(rows('a').map((r) => r.hasAttribute('data-lit'))).toEqual([true, true])
  expect(rows('b')[0]!.hasAttribute('data-lit')).toBe(false)
  point(ball()!, 'pointerout')
  expect(shown()[1]).toBeUndefined()
  expect(view().querySelector('[data-lit]')).toBeNull()
})

test('pointing at a row lights its dot, and leaving it lets go; a finger does neither', async () => {
  await openWith([finished('a'), finished('b')])
  point(rows('a')[0]!, 'pointerover', 'touch')
  expect(shown()[1]).toBeUndefined()
  point(rows('a')[0]!, 'pointerover')
  expect(shown()[1]).toBe('a')
  // The row under the pointer has its own hover: it isn't lit from the ball too.
  expect(view().querySelector('[data-lit]')).toBeNull()
  point(rows('b')[0]!, 'pointerover')
  expect(shown()[1]).toBe('b')
  point(view().querySelector('h3')!, 'pointerover')
  expect(shown()[1]).toBeUndefined()
})

test('moving to a row with the keys lights its dot; the row focused as the Inbox opens doesn’t', async () => {
  await openWith([finished('a', { doneAt: '2026-01-02T00:05:00.000Z' }), finished('b')])
  expect(document.activeElement).toBe(rows('a')[0])
  expect(shown()[1]).toBeUndefined()
  act(() => void rows('a')[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  expect(shown()[1]).toBe('b')
  act(() => view().querySelector<HTMLElement>('button')!.focus())
  expect(shown()[1]).toBeUndefined()
})

test('by touch only a dot tapped is named, until the next tap: not the row, card or box tapped', async () => {
  await openWith([asks('a'), finished('b')])
  const approve = [...view().querySelectorAll('button')].find((b) => b.textContent === 'Approve')!
  const tap = (at: HTMLElement) => {
    point(at, 'pointerdown', 'touch')
    act(() => at.focus())
    point(at, 'click', 'touch')
  }
  act(() => rows('b')[0]!.focus())
  tap(approve)
  expect(shown()[1]).toBeUndefined()
  tap(rows('b')[0]!)
  expect(shown()[1]).toBeUndefined()
  sphere.at.mockReturnValue('a')
  point(ball()!, 'pointerdown', 'touch')
  point(ball()!, 'click', 'touch')
  expect(shown()[1]).toBe('a')
  expect(rows('a')[0]!.getAttribute('aria-expanded')).toBe('true')
  tap(rows('b')[0]!)
  expect(shown()[1]).toBeUndefined()
  // The keys again: it's lit as they move.
  act(() => void rows('b')[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })))
  expect(shown()[1]).toBe('a')
})

test('a click on a dot opens its row and puts focus there: its oldest card, else its reply', async () => {
  await openWith([asks('a'), asks('w', under('a')), finished('b')])
  sphere.at.mockReturnValue('b')
  point(ball()!, 'click')
  expect(rows('b')[0]!.getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(rows('b')[0])
  sphere.at.mockReturnValue('a')
  point(ball()!, 'click')
  expect(document.activeElement).toBe(rows('a')[0])
  expect(rows('b')[0]!.getAttribute('aria-expanded')).toBe('false')
  // Again, it stays open.
  point(ball()!, 'click')
  expect(rows('a')[0]!.getAttribute('aria-expanded')).toBe('true')
  expect(inboxShown()).toBe(true)
  expect(picked).toEqual([])
  // Looking isn't being done with it.
  expect(sent).toEqual([])
})

test('a press that takes focus off the rows leaves the dot under the pointer named', async () => {
  await openWith([finished('a'), finished('b')])
  sphere.at.mockReturnValue('b')
  point(ball()!, 'pointermove')
  expect(document.activeElement).toBe(rows('a')[0])
  act(() => rows('a')[0]!.blur())
  expect(shown()[1]).toBe('b')
})

test('a click on a dot with no row leaves the Inbox and opens its chat', async () => {
  await openWith([runs('a'), finished('b')])
  sphere.at.mockReturnValue('a')
  point(ball()!, 'click')
  expect(inboxShown()).toBe(false)
  expect(picked).toEqual(['a'])
})

test('it’s there only while the Inbox shows, and nothing stays lit', async () => {
  await openWith([finished('a')])
  point(rows('a')[0]!, 'pointerover')
  act(() => showInbox(false))
  await vi.waitFor(() => expect(left).toHaveBeenCalledTimes(1))
  sphere.show.mockClear()
  await openWith([finished('a')])
  expect(shown()[1]).toBeUndefined()
})

test('a canvas that fails leaves no gap', async () => {
  await openWith([runs('a')])
  const broke = vi.mocked(createSphere).mock.lastCall![0]!
  act(() => broke())
  expect(face()).toBeNull()
  expect(line()).toBe('1 running')
  render([finished('a')])
  expect(face()).toBeNull()
  expect(rows('a')).toHaveLength(1)
})
