// @vitest-environment jsdom
// The sidebar slides in and out inside an AnimatePresence (main.tsx), and App draws again on every streamed chunk. Its
// rows must not draw with it: a presence wrapper that hands down a new value on each draw (Motion's default,
// presenceAffectsLayout) reached every row's useIsPresent and redrew each row's ⋯, tooltips and menus, about 255 ms of
// every second of a streamed reply at 4× CPU slowdown. The rows still leave, collapse and come back as before.
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AnimatePresence, domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CoreMessage, PanelTab } from '@kothar/core/shared'
import { Sidebar } from './app-sidebar.tsx'
import { SidePanel } from './controls.tsx'
import { openPopup } from './panel-tab.ts'
import { reloadSides } from './panel-sides.ts'
import { sameChatsButDrafts, sameChatsForChrome, useQuiet } from './quiet.ts'
import { initialState, reduce, type Action, type State } from './state.ts'

// Each row's ⋯, counted as it draws: one per space row, drawn only when its ChatRow is.
const drawn = vi.hoisted(() => ({ more: 0 }))
vi.mock('./menu.tsx', async (original) => {
  const actual = await original<typeof import('./menu.tsx')>()
  return {
    ...actual,
    MoreMenu: (props: ComponentProps<typeof actual.MoreMenu>) => {
      drawn.more++
      return createElement(actual.MoreMenu, props)
    },
  }
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-01-01T00:00:00.000Z'
const info = (id: string, name: string) => ({ id, name, folders: [], files: [], engine: 'fake', archived: false, createdAt: at })
const loaded = reduce(initialState, {
  type: 'snapshot',
  chats: [
    { ...info('s1', 'Kothar'), status: 'running', entries: [{ at, type: 'user.message', text: 'go' }], from: 0, draft: '', queue: [] },
    { ...info('s2', 'Website'), status: 'idle', entries: [], from: 0, draft: '', queue: [] },
    { ...info('s3', 'Docs'), status: 'idle', entries: [], from: 0, draft: '', queue: [], pinned: true },
  ],
} as unknown as CoreMessage)

let root: Root
let host: HTMLElement
let state: State
let shown = true
const noop = () => {}
const NO_PANELS: PanelTab[] = []

// main.tsx's wiring of the left sidebar, with the presence wrapper left at Motion's default: the rows have to hold
// still whatever wraps them.
function App({ state, shown }: { state: State; shown: boolean }) {
  const listed = useQuiet(state.chats, sameChatsButDrafts)
  const chrome = useQuiet(listed, sameChatsForChrome)
  return (
    <AnimatePresence initial={false}>
      {shown && (
        <SidePanel key="sidebar" side="left" overlay={false}>
          <Sidebar
            panels={NO_PANELS}
            nav={{ chats: chrome, selectedId: 's1', connected: true, send: noop, select: noop, askName: noop, groups: state.groups, engines: state.engines }}
            settingsKeys={undefined}
            openSettings={noop}
            body={undefined}
          />
        </SidePanel>
      )}
    </AnimatePresence>
  )
}

beforeEach(() => {
  localStorage.clear()
  reloadSides()
  openPopup(null)
  Element.prototype.scrollIntoView = vi.fn()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  state = loaded
  shown = true
  draw()
})

function draw() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <App state={state} shown={shown} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

function send(action: CoreMessage) {
  state = reduce(state, action as Action)
  draw()
}
const row = (id: string) => host.querySelector<HTMLButtonElement>(`button[data-chat-id="${id}"]`)

test('fifty streamed chunks draw App fifty times and no sidebar row', () => {
  const before = drawn.more
  expect(before).toBeGreaterThanOrEqual(3)
  const node = row('s1')
  for (let i = 0; i < 50; i++) send({ type: 'chat.delta', chatId: 's1', text: `word${i} ` } as CoreMessage)
  expect(drawn.more - before).toBe(0)
  expect(row('s1')).toBe(node)
})

test('a row still changes at once, and a removed space still leaves', async () => {
  send({ type: 'chat.updated', chat: info('s2', 'Website v2') } as CoreMessage)
  expect(row('s2')!.textContent).toContain('Website v2')

  send({ type: 'chat.removed', chatId: 's2' } as CoreMessage)
  await vi.waitFor(() => expect(row('s2')).toBeNull())
  expect(row('s1')).not.toBeNull()
})

test('the sidebar still closes and opens, its rows with it', async () => {
  shown = false
  draw()
  await vi.waitFor(() => expect(row('s1')).toBeNull())
  shown = true
  draw()
  expect(row('s1')).not.toBeNull()
  expect(row('s3')).not.toBeNull()
})
