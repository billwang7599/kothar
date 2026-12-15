// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, SpaceGroup } from '@kothar/core/shared'
import { collapseGroup, reloadCollapsed } from './collapsed-groups.ts'
import { nthSpace, spaceOrder, stepSpace } from './nav.ts'
import { ChatNav } from './sidebar.tsx'
import { dragOnto, stackRows } from './reorder-test-rows.ts'
import { TUCK_MS } from './reorder.ts'
import { initialState, reduce, type ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let sent: ClientMessage[]
let selected: string[]

beforeEach(() => {
  localStorage.clear()
  reloadCollapsed()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  sent = []
  selected = []
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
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

const WORK: SpaceGroup = { id: 'g1', name: 'Work' }
const PLAY: SpaceGroup = { id: 'g2', name: 'Play' }
const GROUPS = [WORK, PLAY]
const A = chat({ id: 'a', name: 'Alpha', order: 0, group: 'g1' })
const B = chat({ id: 'b', name: 'Beta', order: 1, group: 'g1' })
const C = chat({ id: 'c', name: 'Gamma', order: 0 })
const D = chat({ id: 'd', name: 'Delta', order: 0, group: 'g2' })
const WORKER = chat({ id: 'w', name: 'Worker', parentId: 'a', worker: true })

function render(chats: ChatView[], groups: SpaceGroup[] = GROUPS, selectedId = '') {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav
              chats={chats}
              selectedId={selectedId}
              connected
              send={(m) => sent.push(m)}
              select={(id) => selected.push(id)}
              askName={() => {}}
              groups={groups}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const groupEl = (name: string) => container.querySelector(`[role="group"][aria-label="${name}"]`)
const groupRow = (name: string) => groupEl(name)?.querySelector('button[aria-expanded]') as HTMLButtonElement
const names = (el: Element | null) =>
  [...(el?.querySelectorAll('button[data-chat-id]') ?? [])].map((b) => b.getAttribute('data-chat-id'))
const ungrouped = () => container.querySelector('[role="group"][aria-labelledby="spaces-label"]')
const pinned = () => container.querySelector('[role="group"][aria-labelledby="pinned-label"]')
const rowOf = (id: string) => container.querySelector(`button[data-chat-id="${id}"]`) as HTMLButtonElement
const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })))
// A row's ⋯ opens the shared searchable Actions list (menu.tsx MoreMenu): one flat list, its rows options. Esc closes
// any list still open first, as a click elsewhere would.
const items = () => [...document.querySelectorAll('[role="option"]')] as HTMLElement[]
const menuOf = (label: string) => {
  const search = document.querySelector('[data-actions-search], [data-actions-keys]')
  if (search) key(search, 'Escape')
  act(() => (container.querySelector(`[aria-label="More for ${label}"]`) as HTMLButtonElement).click())
  return items()
}
const pick = (label: string) => act(() => items().find((i) => i.textContent === label)!.click())
const typeIn = (input: HTMLInputElement, value: string) => {
  act(() => {
    input.value = value
  })
}

test('groups list their spaces in the groups’ order, above the ungrouped spaces, one step further in', () => {
  render([C, D, B, WORKER, A])
  expect(names(groupEl('Work'))).toEqual(['a', 'w', 'b'])
  expect(names(groupEl('Play'))).toEqual(['d'])
  expect(names(ungrouped())).toEqual(['c'])
  expect(groupEl('Work')!.compareDocumentPosition(groupEl('Play')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(rowOf('a').className).toContain('pl-22')
  expect(rowOf('w').className).toContain('pl-36')
  expect(rowOf('c').className).toContain('pl-8')
  // A group whose id is gone from groups.json counts as no group.
  render([C, chat({ id: 'x', name: 'Lost', group: 'gone' })])
  expect(names(ungrouped())).toEqual(['x', 'c'])
})

test('New group names a group in place: Enter creates it, Escape cancels', () => {
  render([C])
  act(() => (container.querySelector('[aria-label="New group"]') as HTMLButtonElement).click())
  const input = container.querySelector('input[aria-label="New group name"]') as HTMLInputElement
  expect(document.activeElement).toBe(input)
  typeIn(input, '  Side projects ')
  key(input, 'Enter')
  expect(sent).toEqual([{ type: 'group.create', name: 'Side projects' }])
  expect(container.querySelector('input[aria-label="New group name"]')).toBeNull()

  act(() => (container.querySelector('[aria-label="New group"]') as HTMLButtonElement).click())
  const again = container.querySelector('input[aria-label="New group name"]') as HTMLInputElement
  typeIn(again, 'Nope')
  key(again, 'Escape')
  expect(sent).toHaveLength(1)
  expect(container.querySelector('input[aria-label="New group name"]')).toBeNull()
})

// A space's ⋯ → Move to…: the picker under its row (menu.tsx PickerList), the same searchable list.
const moveToOf = (label: string) => {
  menuOf(label)
  pick('Move to…')
  return items()
}

test('a space’s menu has one Move to…, and no entry per group or Move up / Move down', () => {
  render([A, C], GROUPS)
  expect(menuOf('Gamma').map((i) => i.textContent)).toEqual(['Rename', 'Pin', 'Move to…', 'Archive', 'Delete…'])
})

test('Move to… lists the groups, then New group…, and moves the space into the one picked', () => {
  render([A, C], GROUPS)
  expect(moveToOf('Gamma').map((i) => i.textContent)).toEqual(['Work', 'Play', 'New group…'])
  expect(document.querySelector('[data-picker] [aria-label="Move Gamma to"]')).not.toBeNull()
  pick('Play')
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'c', pinned: false, index: Number.MAX_SAFE_INTEGER, group: 'g2' })
  expect(document.querySelector('[data-picker]')).toBeNull()

  // Its own group isn't offered; No group takes it out.
  expect(moveToOf('Alpha').map((i) => i.textContent)).toEqual(['Play', 'No group', 'New group…'])
  pick('No group')
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'a', pinned: false, index: 0, group: null })

  moveToOf('Gamma')
  pick('New group…')
  const input = container.querySelector('input[aria-label="New group name"]') as HTMLInputElement
  typeIn(input, 'Fresh')
  act(() => input.blur())
  expect(sent.at(-1)).toEqual({ type: 'group.create', name: 'Fresh', chatId: 'c' })
})

test('Move to… is keyboard-first: typing filters it, Enter picks, Esc closes it and the row has focus again', async () => {
  render([C], [...GROUPS, { id: 'g3', name: 'Games' }])
  moveToOf('Gamma')
  const search = document.querySelector('[data-picker] [data-actions-search]') as HTMLInputElement
  expect(document.activeElement).toBe(search)
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(search, 'pla')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(items().map((i) => i.textContent)).toEqual(['Play'])
  key(search, 'Enter')
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'c', pinned: false, index: Number.MAX_SAFE_INTEGER, group: 'g2' })

  moveToOf('Gamma')
  key(document.querySelector('[data-picker] [data-actions-search]')!, 'Escape')
  expect(document.querySelector('[data-picker]')).toBeNull()
  // Radix hands focus back a tick after the list goes.
  await act(() => new Promise((done) => setTimeout(done)))
  expect(document.activeElement).toBe(rowOf('c'))
})

test('a group’s menu renames and deletes it; ⌥↑ / ⌥↓ move it', () => {
  render([A, D])
  expect(menuOf('Work').map((i) => i.textContent)).toEqual(['Rename', 'Delete group'])
  pick('Rename')
  const input = container.querySelector('input[aria-label="Group name"]') as HTMLInputElement
  expect(input.value).toBe('Work')
  typeIn(input, 'Jobs')
  key(input, 'Enter')
  expect(sent.at(-1)).toEqual({ type: 'group.rename', groupId: 'g1', name: 'Jobs' })

  expect(menuOf('Play').map((i) => i.textContent)).toEqual(['Rename', 'Delete group'])
  key(groupRow('Work'), 'ArrowDown', { altKey: true })
  expect(sent.at(-1)).toEqual({ type: 'group.move', groupId: 'g1', index: 1 })

  // Nothing is lost, so no confirmation.
  menuOf('Play')
  pick('Delete group')
  expect(sent.at(-1)).toEqual({ type: 'group.delete', groupId: 'g2' })
})

// Rows leave through an exit animation, so wait for it to finish.
const settle = () => act(() => new Promise((done) => setTimeout(done, 50)))

test('a group collapses and expands, showing its count while collapsed, and stays so after a reload', async () => {
  render([A, B, C])
  const row = groupRow('Work')
  expect(row.getAttribute('aria-expanded')).toBe('true')
  expect(row.querySelector('[data-count]')).toBeNull()
  act(() => row.click())
  await settle()
  expect(groupRow('Work').getAttribute('aria-expanded')).toBe('false')
  expect(names(groupEl('Work'))).toEqual([])
  expect(groupRow('Work').querySelector('[data-count]')?.textContent).toBe('2')
  expect(JSON.parse(localStorage.getItem('kothar.collapsedGroups')!)).toEqual(['g1'])

  act(() => root.unmount())
  root = createRoot(container)
  reloadCollapsed()
  render([A, B, C])
  expect(groupRow('Work').getAttribute('aria-expanded')).toBe('false')
  act(() => groupRow('Work').click())
  expect(names(groupEl('Work'))).toEqual(['a', 'b'])
})

test('a collapsed group shows a dot when a space inside is running, waiting or unread', () => {
  act(() => collapseGroup('g1', true))
  const dot = () => groupRow('Work').querySelector('[data-group-dot]')
  render([A, B])
  expect(dot()).toBeNull()
  render([{ ...A, status: 'running' }, B])
  expect(dot()?.getAttribute('data-status')).toBe('running')
  // A worker waiting on the user counts, through its space.
  const asking = chat({
    ...WORKER,
    status: 'waiting',
    items: [{ kind: 'permission', id: 'p', tool: 'Bash', input: {}, outcome: 'pending' } as never],
  })
  render([{ ...A, status: 'running' }, B, asking])
  expect(dot()?.getAttribute('data-status')).toBe('waiting')
  render([{ ...A, doneAt: '2026-02-01T00:00:00.000Z' }, B])
  expect(dot()?.className).toContain('bg-text')
  expect(groupRow('Work').querySelector('.font-semibold')).not.toBeNull()
  // Expanded, the spaces show their own state.
  act(() => collapseGroup('g1', false))
  expect(dot()).toBeNull()
})

test('a collapsed group names how many spaces are in its top status, from two up, on its dot', () => {
  act(() => collapseGroup('g1', true))
  const E = chat({ id: 'e', name: 'Epsilon', order: 2, group: 'g1' })
  // The number is said, not shown: the row's one visible number is its count of spaces.
  const counted = () => groupRow('Work').querySelector('[data-group-needing]')?.textContent ?? null
  const label = () => groupRow('Work').querySelector('[role="img"]')?.getAttribute('aria-label') ?? null
  // One waiting: just the dot, named in words.
  render([{ ...A, status: 'waiting' }, { ...B, status: 'running' }, E])
  expect(groupRow('Work').querySelector('[data-group-dot]')?.getAttribute('data-status')).toBe('waiting')
  expect(counted()).toBeNull()
  expect(label()).toBe('waiting on you')
  // Two waiting (one through its worker), one running: "2 waiting".
  const asking = chat({
    ...WORKER,
    status: 'waiting',
    items: [{ kind: 'permission', id: 'p', tool: 'Bash', input: {}, outcome: 'pending' } as never],
  })
  render([A, { ...B, status: 'waiting' }, { ...E, status: 'running' }, asking])
  expect(counted()).toBeNull()
  expect(label()).toBe('2 waiting')
  expect(groupRow('Work').querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('2 waiting')
  // Nothing busy, three unread: "3 unread".
  const done = { doneAt: '2026-02-01T00:00:00.000Z' }
  render([{ ...A, ...done }, { ...B, ...done }, { ...E, ...done }])
  expect(label()).toBe('3 unread')
  // Unfolded: no dot and no count.
  act(() => collapseGroup('g1', false))
  expect(counted()).toBeNull()
  expect(groupRow('Work').querySelector('[data-group-dot]')).toBeNull()
})

test('pinned spaces show in Pinned, not in their group, and offer no group moves', () => {
  render([{ ...A, pinned: true }, B, C])
  expect(names(pinned())).toEqual(['a'])
  expect(names(groupEl('Work'))).toEqual(['b'])
  const alpha = menuOf('Alpha').map((i) => i.textContent)
  expect(alpha).not.toContain('Move to…')
  // Unpin keeps its group, and sends no place: the core puts it back where it was.
  pick('Unpin')
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'a', pinned: false })
})

// The rows a group draws, once those leaving have finished their exit animation.
const shows = (group: string, ids: string[]) => vi.waitFor(() => expect(names(groupEl(group))).toEqual(ids))

test('opening a space in a folded group (from search, say) shows just its row under the group while it is open', async () => {
  act(() => collapseGroup('g1', true))
  render([A, B, C], GROUPS, 'c')
  await shows('Work', [])
  // Opened: its row shows under the folded header, and only its row. The group stays folded, saved that way too.
  render([A, B, C], GROUPS, 'b')
  expect(groupRow('Work').getAttribute('aria-expanded')).toBe('false')
  await shows('Work', ['b'])
  expect(rowOf('b').closest('[data-peeking]')).not.toBeNull()
  expect(JSON.parse(localStorage.getItem('kothar.collapsedGroups')!)).toEqual(['g1'])
  // In the tab order like any row, but not dragged from there (the group draws none of the rows it would move among).
  expect(rowOf('b').hasAttribute('data-movable')).toBe(false)
  // Another space opened: it folds away again.
  render([A, B, C], GROUPS, 'c')
  await shows('Work', [])
  expect(groupRow('Work').getAttribute('aria-expanded')).toBe('false')
  // From one folded group's space to another's: one row shows at a time.
  act(() => collapseGroup('g2', true))
  render([A, B, C, D], GROUPS, 'a')
  await shows('Work', ['a'])
  await shows('Play', [])
  render([A, B, C, D], GROUPS, 'd')
  await shows('Work', [])
  await shows('Play', ['d'])
})

test('unfolding the group of the open space keeps its row where it is, and folding it again leaves just that row', async () => {
  act(() => collapseGroup('g1', true))
  render([A, B, C], GROUPS, 'b')
  const before = rowOf('b')
  act(() => groupRow('Work').click())
  await shows('Work', ['a', 'b'])
  // The same row, not drawn anew, and movable again now that its group is open.
  expect(rowOf('b')).toBe(before)
  expect(rowOf('b').closest('[data-peeking]')).toBeNull()
  expect(rowOf('b').hasAttribute('data-movable')).toBe(true)
  act(() => groupRow('Work').click())
  expect(groupRow('Work').getAttribute('aria-expanded')).toBe('false')
  await shows('Work', ['b'])
})

test('a subagent opened from a folded group shows with its space above it, and nothing else', async () => {
  act(() => collapseGroup('g1', true))
  render([A, B, C, WORKER], GROUPS, 'w')
  await shows('Work', ['a', 'w'])
  expect(groupRow('Work').getAttribute('aria-expanded')).toBe('false')
})

test('dragging moves spaces into and out of groups, and reorders groups', () => {
  stackRows()
  vi.useFakeTimers()
  render([A, B, C, D])
  // Into a group: after its last space.
  dragOnto(rowOf('c'), rowOf('b'), 'after')()
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'c', pinned: false, index: 2, group: 'g1' })
  // Nothing came back from the core here, so the row goes back after a second.
  act(() => vi.advanceTimersByTime(1_000))
  // Next to a space in another group: into that group.
  dragOnto(rowOf('a'), rowOf('d'), 'before')()
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'a', pinned: false, index: 0, group: 'g2' })
  act(() => vi.advanceTimersByTime(1_000))
  // Within its own group: no group change.
  dragOnto(rowOf('a'), rowOf('b'), 'after')()
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'a', pinned: false, index: 1 })
  act(() => vi.advanceTimersByTime(1_000))
  // Right under the Spaces label: out of its group.
  dragOnto(rowOf('b'), container.querySelector('#spaces-label')!, 'after')()
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'b', pinned: false, index: 0, group: null })
  act(() => vi.advanceTimersByTime(1_000))
  // A group above another: it moves among the groups, its spaces with it.
  dragOnto(groupRow('Play'), groupRow('Work'), 'before')()
  expect(sent.at(-1)).toEqual({ type: 'group.move', groupId: 'g2', index: 0 })
})

test('a space dropped into another group settles there whole, leaving no lifted copy behind', () => {
  stackRows()
  vi.useFakeTimers()
  render([A, B, C, D])
  dragOnto(rowOf('a'), rowOf('d'), 'before')()
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'a', pinned: false, index: 0, group: 'g2' })
  // The core's new order: Alpha is first in Play now.
  render([{ ...A, group: 'g2', order: 0 }, B, C, { ...D, order: 1 }])
  // Its old row in Work doesn't fold away still lifted: it's gone from view at once (the room it left was already
  // closed by the rows that slid), and nothing of it is drawn.
  const copies = [...container.querySelectorAll<HTMLElement>('[data-reorder-row="a"]')]
  const drawn = copies.filter((el) => el.style.display !== 'none')
  expect(drawn).toHaveLength(1)
  expect(groupEl('Play')!.contains(drawn[0]!)).toBe(true)
  expect(copies.filter((el) => groupEl('Work')!.contains(el)).every((el) => el.style.display === 'none')).toBe(true)
  // The row in Play is there at full height from the start (its room was already made), not opening from nothing.
  expect(drawn[0]!.style.height).not.toBe('0px')
})

test('a space dropped onto a folded group glides into its header while the rows below close up, then moves', () => {
  stackRows()
  vi.useFakeTimers()
  collapseGroup('g2', true)
  render([A, B, C, D])
  const header = groupRow('Play').closest<HTMLElement>('[data-reorder-fixed]')!
  const alpha = rowOf('a').closest<HTMLElement>('[data-reorder-row]')!
  const gap = header.getBoundingClientRect().top - 30 - alpha.getBoundingClientRect().top
  dragOnto(rowOf('a'), groupRow('Play'), 'after')()
  // Not sent yet: first it glides up into Play's header (whose rows aren't drawn) and fades as it arrives.
  expect(sent.filter((m) => m.type === 'chat.move')).toEqual([])
  expect(alpha.style.translate).toBe(`0px ${gap}px`)
  expect(alpha.style.filter).toBe('opacity(0)')
  expect(groupRow('Play').closest('[data-reorder-fixed]')!.className).toContain('ring-accent')
  // Every row below where it was closes its room on the same beat, those past Play too.
  const below = rowOf('c').closest<HTMLElement>('[data-reorder-row]')!
  expect(rowOf('b').closest<HTMLElement>('[data-reorder-row]')!.style.translate).toBe('0px -30px')
  expect(below.style.translate).toBe('0px -30px')
  expect(header.style.translate).toBe('0px -30px')
  // Once there, the move goes out: first in Play.
  act(() => vi.advanceTimersByTime(TUCK_MS))
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'a', pinned: false, index: 0, group: 'g2' })
  // The core's new order: Alpha is in folded Play, drawn nowhere, and the rows are already where it puts them: nothing
  // slides back or settles, and the header goes back to rest.
  render([{ ...A, group: 'g2', order: 0 }, B, C, { ...D, order: 1 }])
  expect([...container.querySelectorAll<HTMLElement>('[data-reorder-row="a"]')].every((el) => el.style.display === 'none')).toBe(true)
  expect(rowOf('c').closest<HTMLElement>('[data-reorder-row]')!.style.translate).toBe('')
  expect(container.querySelector('[data-settling]')).toBeNull()
  expect(groupRow('Play').closest('[data-reorder-fixed]')!.className).not.toContain('ring-accent')
  expect(groupRow('Play').textContent).toContain('2')
  // Opened later, Play shows it like any other row, with no settle left over from the drop.
  act(() => collapseGroup('g2', false))
  expect(names(groupEl('Play'))).toEqual(['a', 'd'])
  expect(container.querySelector('[data-settling]')).toBeNull()
})

test('a space dropped onto a folded group comes back out of its header if the move never comes back', () => {
  stackRows()
  vi.useFakeTimers()
  collapseGroup('g2', true)
  render([A, B, C, D])
  dragOnto(rowOf('a'), groupRow('Play'), 'after')()
  act(() => vi.advanceTimersByTime(TUCK_MS))
  expect(sent.at(-1)).toMatchObject({ type: 'chat.move', chatId: 'a', group: 'g2' })
  act(() => vi.advanceTimersByTime(1_000))
  const alpha = rowOf('a').closest<HTMLElement>('[data-reorder-row]')!
  expect(groupEl('Work')!.contains(alpha)).toBe(true)
  expect(alpha.style.filter).toBe('')
  expect(alpha.hasAttribute('data-settling')).toBe(true)
  expect(rowOf('c').closest<HTMLElement>('[data-reorder-row]')!.style.translate).toBe('')
})

test('the keyboard moves a space within its group', () => {
  render([A, B, C])
  key(rowOf('a'), 'ArrowDown', { altKey: true })
  expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'a', pinned: false, index: 1 })
  const before = sent.length
  key(rowOf('b'), 'ArrowDown', { altKey: true })
  expect(sent).toHaveLength(before)
})

test('space shortcuts step through the sidebar’s order, skipping collapsed groups', () => {
  const chats = [C, D, B, A]
  const nav = { groups: GROUPS, collapsed: new Set<string>() }
  expect(spaceOrder(chats, nav).map((c) => c.id)).toEqual(['a', 'b', 'd', 'c'])
  const folded = { groups: GROUPS, collapsed: new Set(['g1']) }
  expect(spaceOrder(chats, folded).map((c) => c.id)).toEqual(['d', 'c'])
  expect(nthSpace(chats, 1, folded)).toBe('d')
  expect(stepSpace(chats, 'd', 1, folded)).toBe('c')
  // From a space in a collapsed group (opened from search), the steps go on from it.
  expect(stepSpace(chats, 'a', 1, folded)).toBe('d')
})

test('groups come with the snapshot and follow groups.updated', () => {
  const snapshot = reduce(initialState, {
    type: 'snapshot',
    engines: [],
    chats: [],
    accounts: [],
    extensions: [],
    modelLists: initialState.modelLists,
    groups: GROUPS,
    memory: {},
    workers: {} as never,
    corePrompts: [],
    workFolder: initialState.workFolder,
    themes: [],
    installed: [],
    communityExtensions: false,
    restart: initialState.restart,
  } as never)
  expect(snapshot.groups).toEqual(GROUPS)
  expect(reduce(snapshot, { type: 'groups.updated', groups: [PLAY] }).groups).toEqual([PLAY])
})

test('a right-click on a space or a group lists what its ⋯ does, in the same order', () => {
  render([A, C], GROUPS)
  const shown = () => [...document.querySelectorAll<HTMLElement>('[data-menu] [role="menuitem"]')].map((i) => i.textContent)
  const rightClick = (el: Element) =>
    act(() => void el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 4, clientY: 4 })))
  const viaMore = menuOf('Gamma').map((i) => i.textContent)
  key(document.querySelector('[data-actions-search]')!, 'Escape')
  rightClick(rowOf('c'))
  expect(shown()).toEqual(viaMore)
  key(document.querySelector('[data-menu]')!, 'Escape')
  rightClick(groupRow('Work'))
  expect(shown()).toEqual(['Rename', 'Delete group'])
})

test('Move to… from a right-click opens the same picker under the row', () => {
  render([A, C], GROUPS)
  act(() => void rowOf('c').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 4, clientY: 4 })))
  const moveTo = [...document.querySelectorAll<HTMLElement>('[data-menu] [role="menuitem"]')].find((i) => i.textContent === 'Move to…')!
  act(() => moveTo.click())
  expect(items().map((i) => i.textContent)).toEqual(['Work', 'Play', 'New group…'])
  // Three entries: a short list, so the list itself (no search field) has the keys.
  expect(document.activeElement).toBe(document.querySelector('[data-picker] [data-actions-keys]'))
})

test('New group… from Move to… leaves focus in the new group’s name', async () => {
  render([C], GROUPS)
  moveToOf('Gamma')
  pick('New group…')
  await act(() => new Promise((done) => setTimeout(done, 5)))
  expect(document.activeElement).toBe(container.querySelector('input[aria-label="New group name"]'))
})
