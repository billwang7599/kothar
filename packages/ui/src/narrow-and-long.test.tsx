// @vitest-environment jsdom
// Narrow widths and long text: edge fades and Wrap lines on wide blocks, twin folder names, the pill row, Copy changes
// back's pinned buttons, and the header name's Hint.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ContextItem } from '@kothar/core/shared'
import { ChatHeader } from './chat/header.tsx'
import { briefPlaceholder } from './chat/composer.tsx'
import { distinctNames } from './context-panel.tsx'
import { FoldersBody } from './chat/folders-body.tsx'
import { receiveCopyChanges } from './folder-copies.tsx'
import { Markdown } from './markdown.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement
let observed: ResizeObserverCallback[]

beforeEach(() => {
  localStorage.clear()
  observed = []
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
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const wrapped = (node: React.ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={{ duration: 0 }}>
      <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)
const render = (node: React.ReactNode) => act(() => root.render(wrapped(node)))

// jsdom lays nothing out, so each test sets the scroll sizes it needs.
function size(element: HTMLElement, { scrollWidth, clientWidth, scrollLeft = 0 }: Record<string, number>) {
  Object.defineProperty(element, 'scrollWidth', { configurable: true, value: scrollWidth })
  Object.defineProperty(element, 'clientWidth', { configurable: true, value: clientWidth })
  element.scrollLeft = scrollLeft
  act(() => {
    element.dispatchEvent(new Event('scroll'))
    for (const callback of observed) callback([], {} as ResizeObserver)
  })
}

test('a wide block fades only on the side with more to see, and not at all when it fits', () => {
  render(<Markdown className="assistant" text={'| a | b |\n|---|---|\n| 1 | 2 |'} />)
  const table = host.querySelector('table')!
  expect(table.classList.contains('edge-fade')).toBe(true)
  size(table, { scrollWidth: 300, clientWidth: 300 })
  expect(table.hasAttribute('data-fade-start') || table.hasAttribute('data-fade-end')).toBe(false)
  size(table, { scrollWidth: 600, clientWidth: 300 })
  expect([table.hasAttribute('data-fade-start'), table.hasAttribute('data-fade-end')]).toEqual([false, true])
  size(table, { scrollWidth: 600, clientWidth: 300, scrollLeft: 150 })
  expect([table.hasAttribute('data-fade-start'), table.hasAttribute('data-fade-end')]).toEqual([true, true])
  size(table, { scrollWidth: 600, clientWidth: 300, scrollLeft: 300 })
  expect([table.hasAttribute('data-fade-start'), table.hasAttribute('data-fade-end')]).toEqual([true, false])
})

test('wide blocks drawn at once are all measured before any is marked, by one observer', () => {
  render(<Markdown className="assistant" text={['```\nx\n```', '| a | b |\n|---|---|\n| 1 | 2 |', '```\ny\n```'].join('\n\n')} />)
  const blocks = [...host.querySelectorAll<HTMLElement>('pre, table')]
  expect(blocks).toHaveLength(3)
  // Marking a block changes the page's layout; a read after that would make the browser lay it all out again.
  const steps: string[] = []
  for (const block of blocks) {
    Object.defineProperty(block, 'scrollWidth', { configurable: true, get: () => (steps.push('read'), 600) })
    Object.defineProperty(block, 'clientWidth', { configurable: true, value: 300 })
    const mark = block.toggleAttribute.bind(block)
    block.toggleAttribute = (name, force) => (steps.push('mark'), mark(name, force))
  }
  const entries = blocks.map((target) => ({ target })) as unknown as ResizeObserverEntry[]
  act(() => {
    for (const callback of observed) callback(entries, {} as ResizeObserver)
  })
  expect(steps.lastIndexOf('read')).toBeLessThan(steps.indexOf('mark'))
  expect(steps.filter((s) => s === 'read')).toHaveLength(3)
  expect(blocks.every((block) => block.hasAttribute('data-fade-end'))).toBe(true)
})

test('Wrap lines shows while a code line overflows, and toggles wrapping with a name and a pressed state', () => {
  render(<Markdown className="assistant" text={'```\n' + 'x'.repeat(400) + '\n```'} />)
  const pre = host.querySelector('pre')!
  const wrap = () => host.querySelector<HTMLButtonElement>('button[aria-label="Wrap lines"]')
  size(pre, { scrollWidth: 300, clientWidth: 300 })
  expect(wrap()).toBeNull()
  size(pre, { scrollWidth: 2000, clientWidth: 300 })
  expect(wrap()!.getAttribute('aria-pressed')).toBe('false')
  expect(pre.hasAttribute('data-wrap')).toBe(false)
  act(() => wrap()!.click())
  expect(wrap()!.getAttribute('aria-pressed')).toBe('true')
  expect(pre.hasAttribute('data-wrap')).toBe(true)
  // Wrapped, nothing overflows, but the toggle stays so it can be turned off.
  size(pre, { scrollWidth: 300, clientWidth: 300 })
  act(() => wrap()!.click())
  expect(pre.hasAttribute('data-wrap')).toBe(false)
})

test('selecting text in a code block marks it, so its corner buttons fade, and clearing or moving the selection brings them back', () => {
  render(<Markdown className="assistant" text={'Before\n\n```\n' + 'x'.repeat(400) + '\n```\n\nAfter'} />)
  const block = host.querySelector<HTMLElement>('.code-block')!
  size(host.querySelector('pre')!, { scrollWidth: 2000, clientWidth: 300 })
  expect(host.querySelector('button[aria-label="Wrap lines"]')).not.toBeNull()
  const select = (node: Node | null) => {
    const selection = document.getSelection()!
    selection.removeAllRanges()
    if (node) selection.selectAllChildren(node)
    act(() => void document.dispatchEvent(new Event('selectionchange')))
  }
  select(host.querySelector('pre code')!)
  expect(block.hasAttribute('data-selecting')).toBe(true)
  // Moving the selection to text outside the block brings its buttons back.
  select(host.querySelector('p')!)
  expect(block.hasAttribute('data-selecting')).toBe(false)
  select(host.querySelector('pre code')!)
  select(null)
  expect(block.hasAttribute('data-selecting')).toBe(false)
})

test('the corner buttons fade while selecting, unless focused from the keyboard, and Wrap lines shows only on hover even when on', () => {
  const css = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8')
  expect(css).toMatch(/\.code-block\[data-selecting\] > button:not\(:focus-visible\) \{\s*opacity: 0 !important;\s*pointer-events: none;/)
  render(<Markdown className="assistant" text={'```\n' + 'x'.repeat(400) + '\n```'} />)
  size(host.querySelector('pre')!, { scrollWidth: 2000, clientWidth: 300 })
  const wrap = () => host.querySelector<HTMLButtonElement>('button[aria-label="Wrap lines"]')!
  act(() => wrap().click())
  expect(wrap().getAttribute('aria-pressed')).toBe('true')
  expect(wrap().className).toContain('opacity-0')
  expect(wrap().className).toContain('focus-visible:opacity-100')
})

test('twin base names get their parents, and unique ones stay as they are', () => {
  const names = distinctNames(['/code/web/src', '/code/api/src', '/code/docs', '/a/x/lib', '/b/x/lib'])
  expect([...names.values()]).toEqual(['web/src', 'api/src', 'docs', 'a/x/lib', 'b/x/lib'])
})

const base: Omit<ChatView, 'id' | 'name'> = {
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
const space: ChatView = { ...base, id: 'space', name: 'Space', folders: ['/code/web/src', '/code/api/src'], workDir: '/w/space' }
const worker: ChatView = { ...base, id: 'sub', name: 'Sub', parentId: 'space', worker: true }
const folder = (path: string, extra: Partial<ContextItem> = {}): ContextItem => ({
  section: 'folders',
  path,
  from: 'space',
  text: '',
  ...extra,
})
const panel = (chatId: string, items: ContextItem[]) => {
  // Rows start closed; open them, as a click would, so what they hold shows.
  localStorage.setItem('kothar.contextOpen', JSON.stringify(items.map((i) => i.path)))
  render(<FoldersBody chat={chatId === 'sub' ? worker : space} items={items} chats={[space, worker]} readOnly={false} connected send={() => {}} />)
}

test('the folders panel titles twin folders with their parents', () => {
  panel('space', [folder('/code/web/src', { mode: 'edit' }), folder('/code/api/src', { mode: 'edit' })])
  expect(host.textContent).toContain('web/src')
  expect(host.textContent).toContain('api/src')
})

test("an inherited item's chips wrap under its name, and its source pill truncates instead of overflowing a worker's row", () => {
  panel('sub', [folder('/code/web/src', { mode: 'edit' })])
  expect(host.querySelector('[data-row-chips]')!.parentElement!.className).toContain('flex-wrap')
  const source = host.querySelector('[data-source-pill]')!
  expect(source.textContent).toBe('From Space')
  expect(source.className).toContain('truncate')
})

test("Copy changes back keeps its buttons outside the list, so only the list scrolls", () => {
  panel('space', [folder('/docs', { mode: 'copy', copy: '/w/space/docs' })])
  act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Copy changes back…')!.click())
  const changes = Array.from({ length: 40 }, (_, i) => ({ path: `src/file-${i}.ts`, kind: 'changed' as const }))
  act(() => receiveCopyChanges({ type: 'context.copyChanges', chatId: 'space', path: '/docs', changes }))
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const list = dialog.querySelector<HTMLElement>('ul[aria-label="Changes"]')!
  const buttons = dialog.querySelector<HTMLElement>('[data-dialog-buttons]')!
  expect(list.className).toContain('overflow-y-auto')
  expect(dialog.className).not.toContain('overflow-y-auto')
  expect(list.contains(buttons)).toBe(false)
  expect(buttons.className).toContain('shrink-0')
})

test('a narrow message box says what Enter does without when', () => {
  expect(briefPlaceholder('Working… Enter sends it next')).toBe('Working… Enter sends it')
  expect(briefPlaceholder('Message')).toBe('Message')
})

test("the header name's Hint shows the full name first, then the folder, then ⌘K for the chat's Actions", async () => {
  const name = 'payments-platform refunds reconciliation for the EU and UK ledgers'
  const chat: ChatView = { ...base, id: 'space', name, folders: ['/code/refunds'] }
  render(
    <ChatHeader
      chat={chat}
      line={[chat]}
      folder="~/code/refunds"
      workFolder={{ defaultPath: '/w', canSandbox: true }}
      engineOff={false}
      send={() => {}}
      openSettings={() => {}}
      sidebarOpen
      toggleSidebar={() => {}}
      contextOpen={false}
      toggleContext={() => {}}
    />,
  )
  const trigger = [...host.querySelectorAll<HTMLElement>('[data-hint]')].find((el) => el.textContent === name)!
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  const hint = document.querySelector('[data-header-hint]')!
  // jsdom isn't a Mac: ⌘K reads Ctrl+K. The key is only here, never as text in the bar.
  expect([...hint.children].map((line) => line.textContent)).toEqual([name, '~/code/refunds', 'Ctrl+K Actions'])
})

test('a code block growing as a reply streams measures its width at most once a frame, after it is drawn, not on every chunk', async () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const fence = (n: number) => '```\n' + 'x'.repeat(n) + '\n```'
  render(<Markdown className="assistant" text={fence(10)} />)
  const pre = host.querySelector('pre')!
  let reads = 0
  Object.defineProperty(pre, 'scrollWidth', { configurable: true, get: () => (reads++, 2000) })
  Object.defineProperty(pre, 'clientWidth', { configurable: true, value: 300 })
  for (const n of [20, 30, 40, 50]) await act(async () => root.render(wrapped(<Markdown className="assistant" text={fence(n)} />)))
  expect(reads).toBe(0)
  expect(frames).toHaveLength(1)
  act(() => frames.shift()!(0))
  // Read just after the frame is drawn, when its layout is done, not inside it.
  expect(reads).toBe(0)
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)))
  expect(reads).toBe(1)
  expect(pre.hasAttribute('data-fade-end')).toBe(true)
  expect(host.querySelector('button[aria-label="Wrap lines"]')).not.toBeNull()
})

test('a table or code block that scrolls sideways is a Tab stop, and only while it does', () => {
  render(<Markdown className="assistant" text={'| a | b |\n|---|---|\n| 1 | 2 |\n\n```\n' + 'x'.repeat(400) + '\n```'} />)
  const table = host.querySelector('table')!
  const pre = host.querySelector('pre')!
  size(table, { scrollWidth: 300, clientWidth: 300 })
  size(pre, { scrollWidth: 300, clientWidth: 300 })
  expect(table.hasAttribute('tabindex')).toBe(false)
  expect(pre.hasAttribute('tabindex')).toBe(false)
  size(table, { scrollWidth: 900, clientWidth: 300 })
  size(pre, { scrollWidth: 2000, clientWidth: 300 })
  expect(table.tabIndex).toBe(0)
  expect(table.getAttribute('aria-label')).toBe('Scrolls sideways')
  expect(pre.tabIndex).toBe(0)
  size(table, { scrollWidth: 300, clientWidth: 300 })
  expect(table.hasAttribute('tabindex')).toBe(false)
  expect(table.hasAttribute('aria-label')).toBe(false)
})
