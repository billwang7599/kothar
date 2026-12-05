// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ContextItem, ExtensionInfo, SpaceGroup } from '@kothar/core/shared'
import { EngineBanner } from './banners.tsx'
import { FoldersBody } from './chat/space-folders.tsx'
import { AGENTS_EMPTY, ContextPanel } from './context-panel.tsx'
import { Switch } from './controls.tsx'
import { CopyRow, receiveCopyChanges } from './folder-copies.tsx'
import { Markdown } from './markdown.tsx'
import { reloadSides } from './panel-sides.ts'
import { setSideOpener, showPanelTab } from './panel-tab.ts'
import { SettingsDialog } from './settings.tsx'
import { ChatNav } from './sidebar.tsx'
import { initialState, reduce, type ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let mounted = false

beforeEach(() => {
  localStorage.clear()
  reloadSides()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  mounted = true
})

afterEach(() => {
  if (mounted) act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function render(node: ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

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

describe('the sidebar', () => {
  test('a group row whose hover card timer outlives it sets no state once unmounted', () => {
    vi.useFakeTimers()
    const groups: SpaceGroup[] = [{ id: 'g1', name: 'Work' }, { id: 'g2', name: 'Play' }]
    const chats = [chat({ id: 'a', name: 'Alpha', order: 1, group: 'g2' }), chat({ id: 'c', name: 'Gamma', order: 0 })]
    render(<ChatNav chats={chats} selectedId="" connected send={() => {}} select={() => {}} askName={() => {}} groups={groups} />)
    act(() =>
      void container
        .querySelector('[aria-label="More for Play"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    )
    act(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === 'Delete group')!.click())
    act(() => root.unmount())
    mounted = false
    act(() => void vi.advanceTimersByTime(1))
    vi.stubGlobal('window', undefined)
    let thrown: unknown
    try {
      vi.runAllTimers()
    } catch (error) {
      thrown = error
    }
    vi.unstubAllGlobals()
    expect(thrown).toBeUndefined()
  })
})

describe('Copy changes back', () => {
  test("each change's checkbox is named by its path and what happened to it", () => {
    render(<CopyRow chatId="space" path="/docs" copy="/w/space/docs" disabled={false} send={() => {}} />)
    act(() => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Copy changes back…')!.click())
    const changes = [
      { path: 'guides/onboarding.md', kind: 'changed' as const },
      { path: 'guides/status-page.md', kind: 'added' as const },
      { path: 'guides/roadmap.md', kind: 'deleted' as const, conflict: true as const },
    ]
    act(() => receiveCopyChanges({ type: 'context.copyChanges', chatId: 'space', path: '/docs', changes }))
    const names = [...document.querySelectorAll('[role="dialog"] input[type="checkbox"]')].map((c) => c.getAttribute('aria-label'))
    expect(names).toEqual(['guides/onboarding.md, changed', 'guides/status-page.md, added', 'guides/roadmap.md, deleted, original changed'])
  })
})

describe('a code block', () => {
  test('Tab reaches Wrap lines before Copy code, the order they sit in', () => {
    const observed: ResizeObserverCallback[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          observed.push(callback)
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    render(<Markdown className="assistant" text={'```\n' + 'x'.repeat(400) + '\n```'} />)
    const pre = container.querySelector('pre')!
    Object.defineProperty(pre, 'scrollWidth', { configurable: true, value: 2000 })
    Object.defineProperty(pre, 'clientWidth', { configurable: true, value: 300 })
    act(() => {
      pre.dispatchEvent(new Event('scroll'))
      for (const callback of observed) callback([], {} as ResizeObserver)
    })
    const order = [...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))
    expect(order.indexOf('Wrap lines')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('Wrap lines')).toBeLessThan(order.indexOf('Copy code'))
  })
})

describe('Switch', () => {
  test.each(['normal', 'small'] as const)('a %s switch has a 24 px hit area that draws nothing', (size) => {
    render(<Switch label="Notes" checked={false} onChange={() => {}} size={size} />)
    const classes = container.querySelector('[role="switch"]')!.className.split(' ')
    expect(classes).toEqual(expect.arrayContaining(['relative', 'before:absolute', 'before:h-24', "before:content-['']"]))
    expect(classes.some((c) => c.startsWith('before:bg-') || c.startsWith('before:border'))).toBe(false)
  })
})

describe('the engine banner', () => {
  test('Open Engines keeps normal button colours while the banner stays amber', () => {
    render(<EngineBanner engine={{ id: 'claude-code', name: 'Claude Code', enabled: true, installed: true, signedIn: false }} openEngines={() => {}} />)
    const button = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Open Engines')!
    const tone = button.closest('[class*="text-amber"], [class*="text-text"]')!
    expect(tone.className).toContain('text-text')
    expect(container.querySelector('[role="status"]')!.className).toContain('text-amber')
  })
})

describe('Settings › Community extensions', () => {
  const counter: ExtensionInfo = {
    id: 'counter',
    name: 'Counter',
    description: 'Counts words.',
    enabled: false,
    settings: [],
    values: {},
    community: { version: '1.0.0', author: 'Someone', uses: ['files'], source: 'marketplace', repo: 'someone/counter' },
  }
  const settings = (communityExtensions: boolean, extension = counter) =>
    render(
      <SettingsDialog
        open
        page="community-extensions"
        openPage={() => {}}
        close={() => {}}
        engines={[]}
        accounts={[]}
        extensions={[extension]}
        modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
        workFolder={{ defaultPath: '/garage/work', canSandbox: true }}
        chooseWorkFolder={() => {}}
        connected
        send={() => {}}
        communityExtensions={communityExtensions}
      />,
    )
  const REASON = 'Turn on Community extensions above to use its switch.'

  test("a locked switch says which switch unlocks it", () => {
    settings(false)
    expect(document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Counter"]')!.disabled).toBe(true)
    expect(document.body.textContent).toContain(REASON)
  })

  test('the line goes once the switch can be used', () => {
    settings(true)
    expect(document.body.textContent).not.toContain(REASON)
    settings(false, { ...counter, enabled: true })
    expect(document.body.textContent).not.toContain(REASON)
  })
})

describe('a dropped connection', () => {
  test('rows keep their last status and read state until the core says otherwise', () => {
    const chats = [chat({ id: 'a', status: 'running' }), chat({ id: 'b', status: 'waiting', doneAt: '2026-01-01T00:00:00.000Z', readAt: '2026-01-02T00:00:00.000Z' })]
    const before = { ...initialState, connected: true, chats }
    const after = reduce(before, { type: 'connection', connected: false })
    expect(after.chats.map((c) => [c.status, c.doneAt, c.readAt])).toEqual(chats.map((c) => [c.status, c.doneAt, c.readAt]))
  })
})

describe('the Context panel', () => {
  const base: Omit<ChatView, 'id' | 'name'> = chat({})
  const space: ChatView = {
    ...base,
    id: 'space',
    name: 'Space',
    folders: ['/code/app'],
    workDir: '/work/space',
    worktrees: { '/code/app': { path: '/work/space/app', branch: 'kothar/app' } },
  }
  const sub: ChatView = { ...base, id: 'sub', name: 'Sub', parentId: 'space', worker: true }
  const app: ContextItem = { section: 'folders', path: '/code/app', from: 'space', enabled: true, text: '', git: true, gitMode: 'worktree' }
  const agents = (from: string): ContextItem => ({ section: 'agents', path: `/garage/chats/${from}/AGENTS.md`, from, enabled: true, text: '' })
  const panel = (tab: string, chatId = 'space', items: ContextItem[] = [app], hide?: () => void) => {
    localStorage.setItem('kothar.panelTab', tab)
    // Folder rows start closed; open them, as a click would, so their checkout shows.
    localStorage.setItem('kothar.contextOpen', JSON.stringify(items.filter((i) => i.section !== 'agents').map((i) => i.path)))
    render(
      <ContextPanel
        chatId={chatId}
        items={items}
        chats={[space, sub]}
        workFolder={{ defaultPath: '/work', canSandbox: true }}
        readOnly={false}
        connected
        send={() => {}}
        hide={hide}
      />,
    )
  }

  test("a narrow sheet's close toggle is called Right sidebar, as in the chat header", () => {
    panel('context', 'space', [app], () => {})
    expect(container.querySelector('button[aria-label="Right sidebar"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Context panel"]')).toBeNull()
  })

  test("Open the checkout keeps its 24 px width in a narrow row", () => {
    localStorage.setItem('kothar.contextOpen', JSON.stringify([app.path]))
    render(<FoldersBody chat={space} items={[app]} chats={[space, sub]} readOnly={false} connected send={() => {}} />)
    const button = container.querySelector<HTMLButtonElement>('button[aria-label^="Open the checkout"]')!
    expect(button.className.split(' ')).toEqual(expect.arrayContaining(['size-24', 'shrink-0']))
  })

  test("a worker's own AGENTS.md says it reaches that worker only", () => {
    // A closed card says it in its preview, and its editor, once opened, as its placeholder.
    const own = () => container.querySelector('[data-instruction-card="own"]')!
    panel('context', 'sub', [agents('space'), agents('sub')])
    expect(own().querySelector('[data-preview]')!.textContent).toBe(AGENTS_EMPTY.worker)
    expect(own().querySelector('[data-card-title]')!.textContent).toBe('Instructions for this subagent')
    expect(container.querySelector('[data-instruction-card="inherited"] [data-card-title]')!.textContent).toBe('From Space')
    // A fresh panel, so the subagent's card isn't still leaving.
    act(() => root.render(<></>))
    panel('context', 'space', [agents('space')])
    expect(own().querySelector('[data-preview]')!.textContent).toBe(AGENTS_EMPTY.own)
    act(() => own().querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="AGENTS.md of Space"]')!.placeholder).toBe(AGENTS_EMPTY.own)
  })

  test('Context has no Setup row: setups are picked from the model menu in the message box', () => {
    panel('context')
    expect(container.querySelector('section[aria-label="Setup"]')).toBeNull()
  })
})

describe('showPanelTab', () => {
  test('opens whichever sidebar holds the tab', () => {
    const opened: string[] = []
    setSideOpener((side) => opened.push(side))
    localStorage.setItem('kothar.panelSides', JSON.stringify({ left: ['context'], right: [] }))
    reloadSides()
    showPanelTab('extension:git/changes')
    showPanelTab('context')
    // The old General opens Context, wherever it sits.
    showPanelTab('general')
    expect(opened).toEqual(['right', 'left', 'left'])
    expect([localStorage.getItem('kothar.panelTab'), localStorage.getItem('kothar.leftPanelTab')]).toEqual(['extension:git/changes', 'context'])
    setSideOpener(() => {})
  })
})
