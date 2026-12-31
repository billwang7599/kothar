// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage } from '@kothar/core/shared'
import { reloadIconChoices } from './icon-visibility.ts'
import { choosePanelTab, chooseSideTab, pruneSpaceTabs, selectTabSpace, sideTab, SPACE_KEY, spaceOf, useSideTab } from './panel-tab.ts'
import { RightSidebar } from './right-sidebar.tsx'
import type { ChatView, State } from './state.ts'

type PanelTab = NonNullable<State['extensionUi']>['panels'][number]

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (id: string, parentId?: string): ChatView => ({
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
  ...(parentId && { parentId }),
})
const chats = [chat('code'), chat('research'), chat('helper', 'code'), chat('deeper', 'helper')]
const GIT = 'extension:git/changes'
const MEMORY = 'extension:memory/memory'
const panels = [
  { extension: 'memory', id: 'memory', title: 'Memory', icon: 'book' },
  { extension: 'git', id: 'changes', title: 'Changes' },
] as PanelTab[]

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]

beforeEach(() => {
  localStorage.clear()
  selectTabSpace(undefined)
  sent = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
  reloadIconChoices()
})

function render(chatId: string, ui: State['extensionUi'] = { chatId, panels, commands: [] }) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <RightSidebar
              chatId={chatId}
              items={[]}
              chats={chats}
              workFolder={{ defaultPath: '/w', canSandbox: true }}
              readOnly={false}
              connected
              send={(m) => void (m.type === 'extension.panel.get' && sent.push(m))}
              extensionUi={ui}
              extensions={[]}
              panelViews={{}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const selected = () => host.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('aria-label')
const tab = (name: string) => [...host.querySelectorAll('[role="tab"]')].find((t) => t.getAttribute('aria-label') === name) as HTMLElement

const PLAN = 'extension:plan/plan'
const withPlan = (empty: boolean) => [...panels, { extension: 'plan', id: 'plan', title: 'Plan', ...(empty && { empty: true as const }) }] as PanelTab[]
const row = () => [...host.querySelectorAll('[role="tab"]')].map((t) => t.getAttribute('aria-label'))

test('a tab with nothing in it is out of the row until it has something, and never takes the open tab’s place', () => {
  render('code', { chatId: 'code', panels: withPlan(true), commands: [] })
  expect(row()).toEqual(['Memory', 'Changes'])
  render('code', { chatId: 'code', panels: withPlan(false), commands: [] })
  expect(row()).toEqual(['Memory', 'Changes', 'Plan'])
  expect(selected()).toBe('Memory')
})

test('an empty tab still opens when asked for (⌘P), there and only there', () => {
  render('code', { chatId: 'code', panels: withPlan(true), commands: [] })
  act(() => void choosePanelTab(PLAN, 'code'))
  expect(selected()).toBe('Plan')
  expect(sent.at(-1)).toMatchObject({ type: 'extension.panel.get', extension: 'plan' })
  // Another space, with no tab of its own, opens on one with something in it rather than the last chosen, empty here.
  render('research', { chatId: 'research', panels: withPlan(true), commands: [] })
  expect(selected()).toBe('Memory')
  expect(row()).toEqual(['Memory', 'Changes'])
  // It has a plan: the last tab chosen opens, as ever.
  render('research', { chatId: 'research', panels: withPlan(false), commands: [] })
  expect(selected()).toBe('Plan')
  // Left for another tab, its icon goes again.
  render('code', { chatId: 'code', panels: withPlan(true), commands: [] })
  act(() => tab('Changes').click())
  expect(row()).toEqual(['Memory', 'Changes'])
})

test('each space comes back to its own right-sidebar tab', () => {
  render('code')
  act(() => tab('Changes').click())
  render('research')
  // Nothing saved for research yet: it opens on the last tab chosen anywhere.
  expect(selected()).toBe('Changes')
  act(() => tab('Memory').click())
  render('code')
  expect(selected()).toBe('Changes')
  render('research')
  expect(selected()).toBe('Memory')
})

test("switching spaces draws the new space's tab at once, never the old one first", () => {
  chooseSideTab('right', GIT, 'code')
  chooseSideTab('right', MEMORY, 'research')
  render('code')
  expect(selected()).toBe('Changes')
  sent = []
  render('research')
  expect(selected()).toBe('Memory')
  // Had Changes shown for research even for one draw, its panel would have asked for its view.
  expect(sent).toEqual([{ type: 'extension.panel.get', chatId: 'research', extension: 'memory', panel: 'memory', place: 'right' }])
})

test("a subagent's chat shows and saves its space's tab, never one of its own", () => {
  chooseSideTab('right', GIT, 'code')
  chooseSideTab('right', MEMORY, 'research')
  render('deeper')
  expect(selected()).toBe('Changes')
  act(() => tab('Memory').click())
  const saved = JSON.parse(localStorage.getItem(SPACE_KEY)!)
  expect(Object.keys(saved).sort()).toEqual(['code', 'research'])
  expect(saved.code.right).toBe(MEMORY)
  expect(spaceOf(chats, 'helper')).toBe('code')
  expect(spaceOf(chats, 'research')).toBe('research')
})

test("a space whose saved tab's extension is off shows the first tab, and gets its tab back when it's on again", () => {
  chooseSideTab('right', GIT, 'code')
  render('code', { chatId: 'code', panels: panels.slice(0, 1), commands: [] })
  // Memory, the only tab left, shows (with one tab there's no tab bar).
  expect(sent).toEqual([{ type: 'extension.panel.get', chatId: 'code', extension: 'memory', panel: 'memory', place: 'right' }])
  expect(JSON.parse(localStorage.getItem(SPACE_KEY)!).code.right).toBe(GIT)
  render('code')
  expect(selected()).toBe('Changes')
})

function LeftProbe({ space }: { space: string }) {
  return <p>{useSideTab('left', space)}</p>
}

test('the left sidebar keeps its own tab per space, apart from the right', () => {
  act(() => root.render(<LeftProbe space="code" />))
  expect(host.textContent).toBe('spaces')
  act(() => chooseSideTab('left', 'extension:plan/plan', 'code'))
  expect(host.textContent).toBe('extension:plan/plan')
  act(() => root.render(<LeftProbe space="research" />))
  // New to research, it starts on the last left tab chosen anywhere.
  expect(host.textContent).toBe('extension:plan/plan')
  act(() => chooseSideTab('left', 'spaces', 'research'))
  expect(host.textContent).toBe('spaces')
  act(() => root.render(<LeftProbe space="code" />))
  expect(host.textContent).toBe('extension:plan/plan')
  expect(sideTab('right', 'code')).toBe('')
})

test('tabs saved before per-space tabs carry over to every space', () => {
  localStorage.setItem('kothar.panelTab', GIT)
  localStorage.setItem('kothar.leftPanelTab', 'extension:plan/plan')
  expect([sideTab('right', 'code'), sideTab('left', 'code'), sideTab('right', 'research')]).toEqual([GIT, 'extension:plan/plan', GIT])
  // Old tabs that no longer exist still fall back, per space too.
  chooseSideTab('right', 'context', 'research')
  expect(sideTab('right', 'research')).toBe('')
})

test('a tab chosen from outside the sidebars goes to the open space', () => {
  selectTabSpace('research')
  expect(choosePanelTab(MEMORY)).toBe('right')
  expect(sideTab('right', 'research')).toBe(MEMORY)
  expect(sideTab('right', 'code')).toBe(MEMORY)
  chooseSideTab('right', GIT, 'code')
  expect(sideTab('right', 'research')).toBe(MEMORY)
})

test("gone spaces' tabs are forgotten, and the map stays bounded", () => {
  chooseSideTab('right', GIT, 'code')
  chooseSideTab('right', MEMORY, 'gone')
  pruneSpaceTabs(['code', 'research'])
  expect(Object.keys(JSON.parse(localStorage.getItem(SPACE_KEY)!))).toEqual(['code'])
  for (let i = 0; i < 205; i++) chooseSideTab('right', GIT, `s${i}`)
  const kept = Object.keys(JSON.parse(localStorage.getItem(SPACE_KEY)!))
  expect(kept).toHaveLength(200)
  expect(kept.at(-1)).toBe('s204')
  expect(kept).not.toContain('code')
})

test('with nothing saved, it opens on a tab with something in it, else Memory, and never switches by itself', () => {
  const three = [{ extension: 'mcp', id: 'servers', title: 'MCP servers' }, ...panels, { extension: 'plan', id: 'plan', title: 'Plan' }] as PanelTab[]
  const ui = (chatId: string) => ({ chatId, panels: three, commands: [] })
  const research = chats.find((c) => c.id === 'research')!
  const quiet = research.items
  try {
    render('research', ui('research'))
    expect(selected()).toBe('Memory')
    // A plan arrives while it's open: the tab stays.
    research.items = [{ kind: 'note', text: 'Plan: Move the site', extension: 'plan' }]
    render('research', ui('research'))
    expect(selected()).toBe('Memory')
    // Opened again there, it starts on the plan; nothing was saved, and a tab the user picks wins from then on.
    render('code', ui('code'))
    expect(selected()).toBe('Memory')
    render('research', ui('research'))
    expect(selected()).toBe('Plan')
    expect(localStorage.getItem(SPACE_KEY)).toBeNull()
    act(() => tab('MCP servers').click())
    render('code', ui('code'))
    render('research', ui('research'))
    expect(selected()).toBe('MCP servers')
  } finally {
    research.items = quiet
  }
})
