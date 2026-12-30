// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { ExtensionViewer as LateExtensionViewer } from './extension-viewer.tsx'
import type { ExtensionView } from '@kothar/extension-api'
import type { ClientMessage } from '@kothar/core/shared'
import { reloadIconChoices, showIcon } from './icon-visibility.ts'
import { NO_TABS, RightSidebar } from './right-sidebar.tsx'
import { initialState, panelKey, reduce, type ChatView, type State } from './state.ts'

// Extension panels load late (extension-viewer.tsx); these tests draw them with their code already in.
beforeAll(async () => void (await LateExtensionViewer.late.start()))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const space: ChatView = {
  id: 'space',
  name: 'Space',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
}
const extensionUi: State['extensionUi'] = {
  chatId: 'space',
  panels: [
    { extension: 'memory', id: 'memory', title: 'Memory', icon: 'book' },
    { extension: 'git', id: 'changes', title: 'Changes' },
  ],
  commands: [{ extension: 'git', id: 'refresh', label: 'Refresh', hint: 'Looks again' }],
}
const view: ExtensionView = {
  type: 'stack',
  children: [
    { type: 'heading', text: 'feat/x' },
    { type: 'badge', text: '2 ahead', tone: 'success' },
    {
      type: 'list',
      label: 'Files',
      items: [{ key: 'a', label: 'a.ts', detail: '+3 −1', action: { name: 'open', value: 'a.ts' } }],
    },
    { type: 'code', language: 'diff', text: '@@ -1 +1 @@\n-old\n+new' },
    { type: 'button', label: 'Again', action: { name: 'again' } },
  ],
}

const extension = (id: string, name: string): State['extensions'][number] => ({
  id,
  name,
  description: '',
  enabled: true,
  settings: [],
  values: {},
})

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]

beforeEach(() => {
  localStorage.clear()
  sent = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  // Icon choices (icon-visibility.ts) live in localStorage; a test that hides icons mustn't leak into the next.
  localStorage.clear()
  reloadIconChoices()
})

function render(
  panelViews: State['panelViews'] = {},
  ui: State['extensionUi'] = extensionUi,
  extensions: State['extensions'] = [extension('git', 'Git')],
) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <RightSidebar
              chatId="space"
              items={[]}
              chats={[space]}
              workFolder={{ defaultPath: '/w', canSandbox: true }}
              readOnly={false}
              connected
              send={(m) => void (m.type !== 'toolCost.get' && sent.push(m))}
              extensionUi={ui}
              extensions={extensions}
              panelViews={panelViews}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const tab = (name: string) => [...host.querySelectorAll('[role="tab"]')].find((t) => t.getAttribute('aria-label') === name) as HTMLElement
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(name)) as HTMLButtonElement

test("an extension's panel is a tab in the right sidebar, asks the core for its view when opened, and says when it's left", () => {
  render()
  expect([...host.querySelectorAll('[role="tab"]')].map((t) => t.getAttribute('aria-label'))).toEqual(['Memory', 'Changes'])
  // The first tab shows out of the box, and asks for its view.
  expect(sent).toEqual([{ type: 'extension.panel.get', chatId: 'space', extension: 'memory', panel: 'memory', place: 'right' }])
  sent = []
  act(() => tab('Changes').click())
  expect(tab('Changes').getAttribute('aria-selected')).toBe('true')
  // The tab it left isn't shown any more, so its extension may idle again.
  expect(sent).toEqual([
    { type: 'extension.panel.close', chatId: 'space', extension: 'memory', panel: 'memory', place: 'right' },
    { type: 'extension.panel.get', chatId: 'space', extension: 'git', panel: 'changes', place: 'right' },
  ])
  expect(host.querySelector('[role="tabpanel"]')!.textContent).toContain('Loading…')
})

test("a tab's header actions sit on its title line as icons, and send their actions", () => {
  localStorage.setItem('kothar.panelTab', 'extension:git/changes')
  const withHeader: ExtensionView = {
    type: 'stack',
    header: [{ type: 'button', label: 'Refresh', icon: 'refresh', variant: 'ghost', action: { name: 'refresh' } }],
    children: [{ type: 'text', text: 'Nothing yet' }],
  }
  render({ [panelKey('space', 'git', 'changes')]: { view: withHeader } })
  const heading = host.querySelector('[data-panel-heading]')!
  expect(heading.querySelector('h2')!.textContent).toBe('Changes')
  const refresh = heading.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!
  expect(refresh.querySelector('svg')).not.toBeNull()
  sent = []
  act(() => refresh.click())
  expect(sent).toEqual([{ type: 'extension.panel.action', chatId: 'space', extension: 'git', panel: 'changes', action: { name: 'refresh' } }])
})

test('the view is drawn with Kothar controls, and its actions go back to the extension', () => {
  localStorage.setItem('kothar.panelTab', 'extension:git/changes')
  render({ [panelKey('space', 'git', 'changes')]: { view } })
  const panel = host.querySelector('[role="tabpanel"]')!
  expect(panel.querySelector('h3')!.textContent).toBe('feat/x')
  expect(panel.textContent).toContain('2 ahead')
  const lines = [...panel.querySelectorAll('pre div')]
  expect(lines.map((l) => l.textContent)).toEqual(['@@ -1 +1 @@', '-old', '+new'])
  expect(lines[2]!.className).toContain('text-green')
  expect(lines[1]!.className).toContain('text-red')
  sent = []
  act(() => button('a.ts').click())
  act(() => button('Again').click())
  expect(sent).toEqual([
    { type: 'extension.panel.action', chatId: 'space', extension: 'git', panel: 'changes', action: { name: 'open', value: 'a.ts' } },
    { type: 'extension.panel.action', chatId: 'space', extension: 'git', panel: 'changes', action: { name: 'again' } },
  ])
})

test("a render error shows in the panel; a tab the chat doesn't have falls back to the first tab", () => {
  localStorage.setItem('kothar.panelTab', 'extension:git/changes')
  render({ [panelKey('space', 'git', 'changes')]: { error: 'git is missing' } })
  expect(host.querySelector('[role="tabpanel"]')!.textContent).toBe('ChangesCouldn’t show Changes.Detailsgit is missingRetry')
  localStorage.setItem('kothar.panelTab', 'extension:gone/panel')
  render()
  expect(tab('Memory').getAttribute('aria-selected')).toBe('true')
})

// Home: no folders, so no Git tab; the Inspector's tab sorts first and starts hidden (icon-visibility.ts).
const homeUi: State['extensionUi'] = {
  chatId: 'space',
  panels: [
    { extension: 'inspector', id: 'activity', title: 'Inspector' },
    { extension: 'mcp', id: 'servers', title: 'MCP servers' },
    { extension: 'memory', id: 'memory', title: 'Memory' },
  ],
  commands: [],
}
const tabNames = () => [...host.querySelectorAll('[role="tab"]')].map((t) => t.getAttribute('aria-label'))
const openPanel = () => host.querySelector('[role="tabpanel"]')?.getAttribute('aria-label')

test("a saved tab the chat doesn't have falls back to Memory, never the empty first tab or a hidden one, and comes back where it exists", () => {
  localStorage.setItem('kothar.panelTab', 'extension:git/changes')
  render({}, homeUi)
  expect(tab('Memory').getAttribute('aria-selected')).toBe('true')
  expect(tabNames()).not.toContain('Inspector')
  // The fallback isn't saved: a chat with Git opens Git again.
  expect(localStorage.getItem('kothar.panelTab')).toBe('extension:git/changes')
  render({ [panelKey('space', 'git', 'changes')]: { view } })
  expect(tab('Changes').getAttribute('aria-selected')).toBe('true')
})

test('a hidden tab the user opened still opens; with every icon hidden, the first tab does', () => {
  localStorage.setItem('kothar.panelTab', 'extension:inspector/activity')
  render({}, homeUi)
  expect(tab('Inspector').getAttribute('aria-selected')).toBe('true')
  expect(openPanel()).toBe('Inspector')
  localStorage.setItem('kothar.panelTab', 'extension:git/changes')
  act(() => {
    showIcon('extension:mcp/servers', false)
    showIcon('extension:memory/memory', false)
  })
  render({}, homeUi)
  // Only the open tab is left in the row, and one tab has nothing to pick, so the bar hides (sidebar-nav.tsx).
  expect(openPanel()).toBe('Inspector')
})

test("an extension the chat's setup leaves out loses its tab and commands there, and the sidebar says it has none", () => {
  localStorage.setItem('kothar.panelTab', 'extension:git/changes')
  render({ [panelKey('space', 'git', 'changes')]: { view } })
  expect(tab('Changes').getAttribute('aria-selected')).toBe('true')
  // The core sends the chat's panels and commands again, without the left-out extension's.
  const leftOut = reduce({ ...initialState, chats: [space], selectedId: 'space' }, {
    type: 'chat.extensions',
    chatId: 'space',
    panels: [],
    commands: [],
  }).extensionUi
  render({}, leftOut)
  // No tab at all: no tab bar, and a line saying so.
  expect([...host.querySelectorAll('[role="tab"]')]).toEqual([])
  expect(host.querySelector('aside')!.textContent).toContain(NO_TABS)
  expect(button('Refresh')).toBeUndefined()
  // Put back, the tab comes back too.
  render({}, extensionUi)
  expect(tab('Changes')).toBeDefined()
})


test("the state keeps each chat's extension tabs and panel views, and shows the other chat's at once on a switch", () => {
  let state = reduce({ ...initialState, chats: [space], selectedId: 'space' }, { type: 'chat.extensions', ...extensionUi! })
  state = reduce(state, { type: 'extension.panel', chatId: 'space', extension: 'git', panel: 'changes', view })
  state = reduce(state, { type: 'chat.extensions', chatId: 'other', panels: [], commands: [] })
  expect(state.extensionUi).toEqual({ ...extensionUi, toggles: [] })
  expect(state.panelViews).toEqual({ [panelKey('space', 'git', 'changes')]: { view } })
  state = reduce(state, { type: 'select', chatId: 'other' })
  expect(state.extensionUi).toEqual({ chatId: 'other', panels: [], commands: [], toggles: [] })
  expect(state.panelViews[panelKey('space', 'git', 'changes')]).toEqual({ view })
})

test("an extension's note keeps the panel it opens", () => {
  const at = '2026-01-01T00:00:00.000Z'
  let state = reduce({ ...initialState, chats: [space], selectedId: 'space' }, { type: 'select', chatId: 'space' })
  state = reduce(state, {
    type: 'chat.entry',
    chatId: 'space',
    entry: { at, type: 'extension.note', text: '3 files changed', extension: 'git', panel: 'changes' },
  })
  expect(state.chats[0]!.items).toEqual([{ kind: 'note', text: '3 files changed', extension: 'git', panel: 'changes' }])
})

test('a row can have a status dot and a link of its own, apart from its action', () => {
  localStorage.setItem('kothar.panelTab', 'extension:git/changes')
  const rows: ExtensionView = {
    type: 'list',
    items: [
      {
        key: 'web',
        label: 'web',
        dot: 'success',
        link: { text: 'localhost:5173', url: 'http://localhost:5173/' },
        action: { name: 'open', value: 'web' },
      },
      { key: 'plain', label: 'plain' },
    ],
  }
  render({ [panelKey('space', 'git', 'changes')]: { view: rows } })
  const [web, plain] = [...host.querySelectorAll('[role="tabpanel"] li')]
  expect(web!.querySelector('[data-tone]')!.getAttribute('data-tone')).toBe('success')
  expect(web!.querySelector('[data-tone]')!.className).toContain('bg-green')
  const link = web!.querySelector('a')!
  expect([link.textContent, link.getAttribute('href'), link.getAttribute('target')]).toEqual([
    'localhost:5173',
    'http://localhost:5173/',
    '_blank',
  ])
  expect(link.closest('button')).toBeNull()
  expect(plain!.querySelector('[data-tone]')).toBeNull()
  expect(plain!.querySelector('a')).toBeNull()
})

test('followed output shows its last lines and stays at the end as it grows, unless scrolled up', () => {
  localStorage.setItem('kothar.panelTab', 'extension:git/changes')
  const log = (lines: number): ExtensionView => ({
    type: 'code',
    text: Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join('\n'),
    maxLines: 3,
    follow: true,
  })
  const key = panelKey('space', 'git', 'changes')
  // jsdom lays nothing out, so the log says how tall it is.
  const scrolls: number[] = []
  const pre = () => host.querySelector('[role="tabpanel"] pre') as HTMLPreElement
  const sized = (el: HTMLPreElement) => {
    let top = 0
    Object.defineProperties(el, {
      scrollHeight: { configurable: true, get: () => 1000 },
      clientHeight: { configurable: true, get: () => 200 },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          scrolls.push(value)
          top = value
        },
      },
    })
  }
  render({ [key]: { view: log(5) } })
  expect([...pre().querySelectorAll('div')].map((d) => d.textContent)).toEqual([
    '2 earlier lines',
    'line 3',
    'line 4',
    'line 5',
  ])
  sized(pre())
  render({ [key]: { view: log(6) } })
  expect(scrolls).toEqual([1000])
  // Scrolled up to read: new lines don't pull it back down.
  act(() => {
    pre().scrollTop = 100
    pre().dispatchEvent(new Event('scroll'))
  })
  render({ [key]: { view: log(7) } })
  expect(scrolls).toEqual([1000, 100])
  // Back at the end, it follows again.
  act(() => {
    pre().scrollTop = 800
    pre().dispatchEvent(new Event('scroll'))
  })
  render({ [key]: { view: log(8) } })
  expect(scrolls).toEqual([1000, 100, 800, 1000])
})

