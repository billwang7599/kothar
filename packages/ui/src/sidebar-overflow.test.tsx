// @vitest-environment jsdom
// The sidebar never scrolls sideways: rows give way inside the sidebar's width instead of pushing past it. jsdom has no
// layout, so these check the classes that make that so; the real widths were checked in a browser at 180 to 420 px.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { reloadCollapsed } from './collapsed-groups.ts'
import { ChatNav } from './sidebar.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  localStorage.clear()
  reloadCollapsed()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const LONG = 'A space with an extremely long name that should truncate nicely in a narrow sidebar'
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

// A space on one engine, a chain of workers under it (one on another engine), and a space on a third engine.
const CHATS = [
  chat({ id: 's', name: LONG, group: 'g1' }),
  chat({ id: 'w1', name: `${LONG} 1`, parentId: 's', worker: true }),
  chat({ id: 'w2', name: `${LONG} 2`, parentId: 'w1', worker: true, engine: 'claude-code' }),
  chat({ id: 'w3', name: `${LONG} 3`, parentId: 'w2', worker: true, engine: 'claude-code' }),
  chat({ id: 'w4', name: `${LONG} 4`, parentId: 'w3', worker: true, engine: 'claude-code' }),
  chat({ id: 'p', name: 'pi space', engine: 'pi' }),
]

function render() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav
              chats={CHATS}
              selectedId="s"
              connected
              send={() => {}}
              select={() => {}}
              askName={() => {}}
              groups={[{ id: 'g1', name: `${LONG} group` }]}
              engines={[{ id: 'fake', name: 'Fake' }, { id: 'claude-code', name: 'Claude Code' }]}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const row = (id: string) => container.querySelector<HTMLButtonElement>(`button[data-chat-id="${id}"]`)!
const classes = (el: Element | null) => [...(el?.classList ?? [])]

test('the sidebar clips sideways instead of scrolling, and its rows can shrink', () => {
  render()
  const nav = container.querySelector('nav')!
  expect(classes(nav)).toEqual(expect.arrayContaining(['overflow-x-hidden', 'overflow-y-auto', 'min-w-0']))
  for (const button of container.querySelectorAll('nav button[data-chat-id], nav button[data-group-id]')) {
    expect(classes(button)).toContain('min-w-0')
    expect(classes(button.parentElement)).toContain('min-w-0')
  }
})

test('names truncate but keep a few letters, and nothing else in a row keeps its width', () => {
  render()
  for (const id of ['s', 'w1', 'w2', 'w3', 'w4']) {
    const name = row(id).querySelector('[data-unread], span.truncate')!
    expect(classes(name)).toEqual(expect.arrayContaining(['truncate', 'min-w-[2.5em]']))
    // An Arabic or Hebrew name reads from its own side, so its end is cut, not its beginning.
    expect(name.getAttribute('dir')).toBe('auto')
  }
  expect(container.querySelector('button[data-group-id] span.truncate')!.getAttribute('dir')).toBe('auto')
  // Inside a row's button, only the dot and icons keep their width.
  for (const el of container.querySelectorAll('nav button[data-chat-id] > *')) {
    if (classes(el).includes('shrink-0')) expect(el.textContent).toBe('')
  }
})

test('a subagent says so in its description, not with a badge, and never as "worker"', () => {
  render()
  expect(row('w1').textContent).toBe(`${LONG} 1`)
  expect(row('w1').getAttribute('aria-description')).toContain('(subagent)')
  expect(row('s').getAttribute('aria-description')).not.toContain('(subagent)')
  for (const id of ['s', 'w1', 'w2', 'p']) expect(row(id).getAttribute('aria-description')).not.toMatch(/worker/i)
})

test('rows show no engine tag, even across engines; only the description names it', () => {
  render()
  for (const id of ['s', 'w1', 'w2', 'p']) expect(row(id).querySelector('[data-engine], [data-engine-mark]')).toBeNull()
  expect(row('p').textContent).toBe('pi space')
  expect(row('w2').getAttribute('aria-description')).toContain('Claude Code')
})

test('every row names its engine as the user knows it, not its id, and subagents end with "(subagent)"', () => {
  render()
  expect(row('w1').getAttribute('aria-description')).toMatch(/ · Fake \(subagent\)$/)
  expect(row('w2').getAttribute('aria-description')).toMatch(/ · Claude Code \(subagent\)$/)
  // A space with Actions says so last, with their keys (UI-09): the ⋯ isn't a Tab stop any more.
  expect(row('s').getAttribute('aria-description')).toMatch(/ · Fake · Actions: .+$/)
  // An engine Kothar doesn't list (gone, or not detected yet) falls back to its id.
  expect(row('p').getAttribute('aria-description')).toMatch(/ · pi · Actions: .+$/)
})

test('deep workers stop indenting after three levels', () => {
  render()
  const indent = (id: string) => classes(row(id)).find((c) => /^pl-\d+$/.test(c))
  // Inside a group: one step further in, then capped.
  expect(indent('w2')).toBe(indent('w3'))
  expect(indent('w3')).toBe(indent('w4'))
})

test('while labels show, every row keeps the same room for the fold and the ⋯, so engine labels end at one edge', () => {
  render()
  // A space with a fold and a ⋯, a worker with a fold only, a worker with neither, a space with a ⋯ only.
  for (const id of ['s', 'w1', 'w4', 'p']) {
    const fold = row(id).nextElementSibling!
    expect(classes(fold)).toContain('@min-[216px]:min-w-[33px]')
    const menu = fold.nextElementSibling!
    if (menu.hasAttribute('data-row-action')) expect(menu.querySelector('button[aria-label^="More for"]')).not.toBeNull()
    else expect(classes(menu)).toEqual(expect.arrayContaining(['hidden', '@min-[216px]:block', 'w-[26px]']))
  }
  // The ⋯'s own place is 24 px plus a 2 px margin: the spacer matches it.
  expect(classes(row('p').nextElementSibling!.nextElementSibling)).toEqual(expect.arrayContaining(['mr-2']))
})

test('a list cut short fades at the edge with more to see: no scrollbar shows at rest to say so', () => {
  render()
  const nav = container.querySelector<HTMLElement>('nav')!
  expect(nav.classList.contains('edge-fade-y')).toBe(true)
  Object.defineProperties(nav, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } })
  const faded = (scrollTop: number) => {
    nav.scrollTop = scrollTop
    act(() => void nav.dispatchEvent(new Event('scroll')))
    return ['data-fade-start', 'data-fade-end'].map((side) => nav.hasAttribute(side))
  }
  expect([faded(0), faded(200), faded(600)]).toEqual([[false, true], [true, true], [true, false]])
})
