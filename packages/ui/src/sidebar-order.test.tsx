// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatInfo, ClientMessage } from '@kothar/core/shared'
import { bySpaceOrder } from '@kothar/core/shared'
import { ChatNav } from './sidebar.tsx'
import { dragOnto, pointer, stackRows } from './reorder-test-rows.ts'
import { initialState, reduce, type ChatView, type State } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let sent: ClientMessage[]

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  sent = []
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const chat = (change: Partial<ChatView>): ChatView => ({
  id: 'c1',
  name: 'demo',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...change,
})

const HOME = chat({ id: 'main', name: 'Home', extension: 'home', createdAt: '2025-01-01T00:00:00.000Z' })
const A = chat({ id: 'a', name: 'Alpha', order: 0 })
const B = chat({ id: 'b', name: 'Beta', order: 1 })
const C = chat({ id: 'c', name: 'Gamma', order: 2 })
const WORKER = chat({ id: 'w', name: 'Worker', parentId: 'a', worker: true })

function render(chats: ChatView[], connected = true) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav
              chats={chats}
              selectedId=""
              connected={connected}
              send={(m) => sent.push(m)}
              select={() => {}}
              askName={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const group = (label: string) => container.querySelector(`[role="group"][aria-labelledby="${label}-label"]`)
const names = (el: Element | null) => [...(el?.querySelectorAll('button[aria-description]') ?? [])].map((b) => b.textContent)
const rowOf = (name: string) =>
  [...container.querySelectorAll('button[aria-description]')].find((b) => b.textContent?.startsWith(name)) as HTMLButtonElement
// A row that left its group runs its (zero-length) exit before it goes.
const closed = () => act(() => new Promise((done) => setTimeout(done, 50)))
const key = (el: Element, k: string, altKey = true) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, altKey, bubbles: true, cancelable: true })))
// A row's ⋯ opens the shared Actions list (menu.tsx MoreMenu); Esc closes any list still open first.
const menuItems = (name: string) => {
  const search = document.querySelector('[data-actions-search]')
  if (search) key(search, 'Escape', false)
  act(() => (container.querySelector(`[aria-label="More for ${name}"]`) as HTMLButtonElement).click())
  return [...document.querySelectorAll('[role="option"]')] as HTMLElement[]
}

test('spaces follow their saved order, pinned ones in their own group on top, workers under their space', () => {
  render([C, HOME, { ...B, pinned: true, order: 0 }, WORKER, A, chat({ id: 'n', name: 'New' })])
  expect(container.querySelector('#pinned-label')?.textContent).toBe('Pinned')
  expect(names(group('pinned'))).toEqual(['Beta'])
  expect(names(group('spaces'))).toEqual(['New', 'Alpha', 'Worker', 'Gamma'])
  expect(rowOf('Home').compareDocumentPosition(group('pinned')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('with nothing pinned there is no Pinned group', () => {
  render([A, B])
  expect(container.querySelector('#pinned-label')).toBeNull()
  expect(group('pinned')).toBeNull()
})

test('dragging a space: it lifts and follows, the rows it passes slide aside, and it lands where it’s let go', async () => {
  stackRows()
  render([A, B, C, WORKER])
  expect(rowOf('Alpha').hasAttribute('data-movable')).toBe(true)
  expect(rowOf('Worker').hasAttribute('data-movable')).toBe(false)
  expect(rowOf('Home')).toBeUndefined()

  const gamma = () => rowOf('Gamma').closest('[data-reorder-row]')!
  const drop = dragOnto(rowOf('Gamma'), rowOf('Alpha'), 'before')
  expect(gamma().hasAttribute('data-dragging')).toBe(true)
  // Alpha (with its worker under it) and Beta slide down a row to make room.
  const dy = (el: Element) => parseFloat((el as HTMLElement).style.translate.split(' ')[1] ?? '0')
  expect(dy(rowOf('Alpha').closest('[data-reorder-row]')!)).toBe(30)
  expect(dy(rowOf('Worker').closest('[data-reorder-row]')!)).toBe(30)
  expect(dy(rowOf('Beta').closest('[data-reorder-row]')!)).toBe(30)
  drop()
  expect(sent).toEqual([{ type: 'chat.move', chatId: 'c', pinned: false, index: 0 }])
  // The rows hold where the drop left them until the new order arrives, so the space settles in rather than popping
  // back first.
  expect(gamma().hasAttribute('data-dragging')).toBe(true)
  render([{ ...C, order: -1 }, A, B, WORKER])
  expect(container.querySelector('[data-dragging]')).toBeNull()
  render([A, B, C, WORKER])

  // After a space with workers, it lands after the space, below its last worker.
  sent = []
  dragOnto(rowOf('Gamma'), rowOf('Worker'), 'after')()
  expect(sent).toEqual([{ type: 'chat.move', chatId: 'c', pinned: false, index: 1 }])
})

test('Escape mid-drag puts the space back, and the release neither moves nor opens it', () => {
  stackRows()
  render([A, B, C])
  dragOnto(rowOf('Gamma'), rowOf('Alpha'), 'before')
  act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(container.querySelector('[data-dragging]')).toBeNull()
  pointer(rowOf('Gamma'), 'pointerup', 0)
  expect(sent).toEqual([])
})

test('dropping a space into the pinned group pins it; a worker row can’t be dragged', async () => {
  stackRows()
  render([{ ...A, pinned: true }, B, C, chat({ id: 'w2', name: 'Helper', parentId: 'b', worker: true })])
  dragOnto(rowOf('Gamma'), rowOf('Alpha'), 'after')()
  expect(sent).toEqual([{ type: 'chat.move', chatId: 'c', pinned: true, index: 1 }])
  render([{ ...A, pinned: true }, { ...C, pinned: true, order: 1 }, B, chat({ id: 'w2', name: 'Helper', parentId: 'b', worker: true })])

  // The row it left in the spaces list folds away first.
  await closed()
  sent = []
  dragOnto(rowOf('Helper'), rowOf('Gamma'), 'before')()
  expect(sent).toEqual([])
  expect(container.querySelector('[data-dragging]')).toBeNull()
})

test('Alt+Arrow keys move a focused space within its group', () => {
  render([A, B, C])
  key(rowOf('Beta'), 'ArrowUp')
  key(rowOf('Beta'), 'ArrowDown')
  key(rowOf('Alpha'), 'ArrowUp')
  key(rowOf('Gamma'), 'ArrowDown')
  key(rowOf('Beta'), 'ArrowDown', false)
  expect(sent).toEqual([
    { type: 'chat.move', chatId: 'b', pinned: false, index: 0 },
    { type: 'chat.move', chatId: 'b', pinned: false, index: 2 },
  ])
})

test('the row menu pins, unpins and moves a space, offering only the moves it can make', () => {
  render([{ ...A, pinned: true }, B, C])
  const beta = menuItems('Beta')
  expect(beta.map((i) => i.textContent)).toEqual(['Rename…', 'Pin', 'Move to new group…', 'Move down', 'Archive', 'Delete…'])
  act(() => beta.find((i) => i.textContent === 'Pin')!.click())
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'b', pinned: true, index: 1 })

  const gamma = menuItems('Gamma')
  expect(gamma.map((i) => i.textContent)).toContain('Move up')
  expect(gamma.map((i) => i.textContent)).not.toContain('Move down')
  act(() => gamma.find((i) => i.textContent === 'Move up')!.click())
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'c', pinned: false, index: 0 })

  const alpha = menuItems('Alpha')
  act(() => alpha.find((i) => i.textContent === 'Unpin')!.click())
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'a', pinned: false })
})

test('archived spaces and a disconnected sidebar can’t be reordered', () => {
  render([A, { ...B, archived: true }], false)
  expect(rowOf('Alpha').hasAttribute('data-movable')).toBe(false)
  key(rowOf('Alpha'), 'ArrowDown')
  expect(sent).toEqual([])
})

// What the core does with a chat.move (chat-lifecycle.ts moveChat): renumber the group the space joins, with pinned
// cleared by leaving it out, and send each changed chat's whole info as JSON, which drops the cleared field. Unpin sends
// no index; these spaces were pinned with no saved spot, so they go to the top, as the core does.
const coreMove = (chats: ChatInfo[], m: Extract<ClientMessage, { type: 'chat.move' }>): ChatInfo[] => {
  const moved = chats.find((c) => c.id === m.chatId)!
  const group = chats
    .filter((c) => !c.extension && !c.parentId && !!c.pinned === m.pinned && c.id !== m.chatId)
    .sort(bySpaceOrder)
  group.splice(Math.max(0, Math.min(m.index ?? 0, group.length)), 0, moved)
  return group.flatMap((info, order) => {
    if (info.order === order && !!info.pinned === m.pinned) return []
    const { pinned, ...rest } = info
    return [JSON.parse(JSON.stringify({ ...rest, order, ...(m.pinned && { pinned: true }) })) as ChatInfo]
  })
}
const infoOf = ({ status, items, entries, from, shift, draft, queue, waits, run, ...info }: ChatView): ChatInfo => info

test('Unpin takes a space out of Pinned and back into the spaces list, and pinning it again works, after reload too', async () => {
  const start = [HOME, { ...A, pinned: true, order: 0 }, { ...B, pinned: true, order: 1 }, C].map((c) => ({
    ...infoOf(c),
    status: 'idle' as const,
    entries: [],
    draft: '',
    queue: [],
  }))
  let state: State = reduce(initialState, {
    type: 'snapshot',
    engines: [],
    accounts: [],
    chats: start,
    extensions: [],
    modelLists: { chat: [], planning: [], searching: [], workers: [] },
    memory: {},
    workers: { start: true, limit: 4, ownCheckouts: true, instructions: { id: 'i', label: 'i', where: 'instructions', default: '', text: '' } },
    corePrompts: [],
    workFolder: { defaultPath: '/g/work', canSandbox: true },
    themes: [],
    installed: [],
    communityExtensions: false,
    restart: { changes: [], canRestart: false },
  })
  // A row leaving a group plays its (zero-length) exit animation before it goes.
  const settle = () => act(() => new Promise((done) => setTimeout(done, 30)))
  const click = async (name: string, label: string) => {
    render(state.chats)
    sent = []
    // Earlier tests' lists can linger in the page; this one is the newest.
    act(() => (container.querySelector(`[aria-label="More for ${name}"]`) as HTMLButtonElement).click())
    const menu = [...document.querySelectorAll('[role="listbox"]')].at(-1)!
    const item = [...menu.querySelectorAll<HTMLElement>('[role="option"]')].find((i) => i.textContent === label)!
    act(() => item.click())
    const move = sent.at(-1) as Extract<ClientMessage, { type: 'chat.move' }>
    for (const info of coreMove(state.chats.map(infoOf), move)) state = reduce(state, { type: 'chat.updated', chat: info })
    render(state.chats)
    await settle()
  }

  await click('Beta', 'Unpin')
  expect(names(group('pinned'))).toEqual(['Alpha'])
  expect(names(group('spaces'))).toEqual(['Beta', 'Gamma'])
  expect(state.chats.find((c) => c.id === 'b')?.pinned).toBeUndefined()

  await click('Alpha', 'Unpin')
  expect(group('pinned')).toBeNull()
  expect(names(group('spaces'))).toEqual(['Alpha', 'Beta', 'Gamma'])

  await click('Gamma', 'Pin')
  expect(names(group('pinned'))).toEqual(['Gamma'])
  await click('Gamma', 'Unpin')
  expect(group('pinned')).toBeNull()
  await click('Beta', 'Pin')
  expect(names(group('pinned'))).toEqual(['Beta'])
  expect(names(group('spaces'))).toEqual(['Gamma', 'Alpha'])

  // A reload gets the same places from the core's saved infos.
  render(state.chats.map((c) => ({ ...c, ...(JSON.parse(JSON.stringify(infoOf(c))) as ChatInfo) })))
  expect(names(group('pinned'))).toEqual(['Beta'])
  expect(names(group('spaces'))).toEqual(['Gamma', 'Alpha'])
})
