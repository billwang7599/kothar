// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage } from '@kothar/core/shared'
import { Chat } from './chat.tsx'
import { ImageLightbox } from './chat-image.tsx'
import { fileLinksChecked, forgetFileLinks } from './file-links.tsx'
import { forgetExtensionIcons, rememberExtensionIcons } from './panel-icons.tsx'
import { ShortcutsPage } from './settings/shortcuts.tsx'
import { reloadShortcuts, resetAllBindings, setBinding, shortcutActions } from './shortcuts.ts'
import type { ChatView, Item } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let sent: ClientMessage[]

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  HTMLElement.prototype.scrollTo = vi.fn()
  HTMLElement.prototype.scrollIntoView = vi.fn()
  sent = []
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  window.getSelection()?.removeAllRanges()
  localStorage.clear()
  reloadShortcuts()
  forgetFileLinks()
  forgetExtensionIcons()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const ITEMS: Item[] = [
  { kind: 'user', text: 'Why does split(100, 3) give 33?', entry: 0 },
  { kind: 'tool', toolId: 't1', name: 'Read', summary: 'src/split.py', state: 'done', output: 'def split(total, people):' },
  { kind: 'note', text: 'Made the artifact "Shares per person"', extension: 'artifacts', panel: 'artifacts', card: { title: 'Shares per person', badge: 'Chart' } },
  { kind: 'text', text: 'It used integer division. Everything else looks ready.', entry: 1 },
]

function wrap(node: React.ReactNode) {
  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig transition={{ duration: 0 }}>
        <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  )
}

function render(items: Item[] = ITEMS) {
  const view: ChatView = {
    id: 'c1',
    name: 'tipsplit',
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'idle',
    items,
    draft: '',
    queue: [],
  }
  act(() =>
    root.render(
      wrap(
        <Chat
          chat={view}
          chats={[view]}
          engines={[{ id: 'fake', enabled: true, installed: true, signedIn: true }]}
          connected
          send={(m) => sent.push(m)}
          openSettings={() => {}}
          sidebarOpen
          toggleSidebar={() => {}}
          contextOpen={false}
          contextOverlay={false}
          toggleContext={() => {}}
          columnPx={720}
          notify={() => {}}
          workFolder={{ defaultPath: '/work', canSandbox: true }}
        />,
      ),
    ),
  )
}

const quoteButton = () => document.querySelector<HTMLButtonElement>('[data-quote-selection]')
const quoteCards = () => [...document.querySelectorAll('[data-composer] [data-quote-card]:not([data-leaving]) [data-quote-text]')].map((el) => el.textContent)
const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!
const press = (key: string, code: string, more: KeyboardEventInit = {}, target: EventTarget = document.body) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ctrlKey: true, ...more }))
  })

function selectText(text: string) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node && !node.textContent?.includes(text)) node = walker.nextNode()
  if (!node) throw new Error(`no text ${text}`)
  const start = node.textContent!.indexOf(text)
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, start + text.length)
  act(() => {
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
}

test('the Quote shortcut quotes the selected text, and shows on the button', () => {
  render()
  selectText('Everything else looks ready.')
  expect(quoteButton()?.textContent).toBe("QuoteCtrl+'")
  expect(quoteButton()?.getAttribute('aria-keyshortcuts')).toBe("Control+'")
  press("'", 'Quote')
  expect(box().value).toBe('')
  expect(quoteCards()).toEqual(['Quote: Everything else looks ready.'])
  expect(quoteButton()).toBeNull()
})

test('the Quote shortcut does nothing without a selection, and can be remapped', () => {
  render()
  press("'", 'Quote')
  expect(quoteCards()).toEqual([])
  act(() => setBinding('quote', 'Mod+Shift+Q'))
  selectText('integer division')
  expect(quoteButton()?.textContent).toBe('QuoteCtrl+Shift+Q')
  press("'", 'Quote')
  expect(quoteCards()).toEqual([])
  press('Q', 'KeyQ', { shiftKey: true })
  expect(quoteCards()).toEqual(['Quote: integer division'])
  act(() => resetAllBindings())
})

test('the Quote button hides while a dialog is open, and comes back after', async () => {
  render()
  selectText('integer division')
  expect(quoteButton()).not.toBeNull()
  const dialog = document.body.appendChild(document.createElement('div'))
  dialog.setAttribute('role', 'dialog')
  await act(async () => {})
  expect(quoteButton()).toBeNull()
  press("'", 'Quote')
  expect(box().value).toBe('')
  dialog.remove()
  await act(async () => {})
  expect(quoteButton()).not.toBeNull()
})

function LightboxHarness({ mounted }: { mounted: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" data-opener onClick={() => setOpen(true)}>
        Open chart
      </button>
      {mounted && <ImageLightbox open={open} onOpenChange={setOpen} url="https://example.com/chart.png" title="Chart" />}
    </>
  )
}

test('closing the image lightbox gives focus back to what opened it', async () => {
  act(() => root.render(wrap(<LightboxHarness mounted />)))
  const opener = container.querySelector<HTMLButtonElement>('[data-opener]')!
  opener.focus()
  act(() => opener.click())
  expect(document.querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true)
  // jsdom never ends the exit animation, so the dialog goes the way it would once it has faded out.
  act(() => root.render(wrap(<LightboxHarness mounted={false} />)))
  await act(() => new Promise((done) => setTimeout(done, 20)))
  expect(document.activeElement).toBe(opener)
})

test("a path in a tool row's summary is plain text: clicking it unfolds the row, and the link is inside", () => {
  vi.useFakeTimers()
  render()
  act(() => vi.advanceTimersByTime(50))
  act(() => fileLinksChecked({ type: 'files.checked', chatId: 'c1', paths: { 'src/split.py': '/work/c1/src/split.py' } }))
  const row = [...container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find((b) => b.textContent?.includes('Read'))!
  expect(row.querySelector('[data-file-link]')).toBeNull()
  const path = [...row.querySelectorAll('span')].find((s) => s.textContent === 'src/split.py')!
  act(() => path.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(row.getAttribute('aria-expanded')).toBe('true')
  expect(sent.some((m) => m.type === 'file.open')).toBe(false)
  const unfolded = container.querySelector('[data-testid="tool-summary"]')!
  expect(unfolded.querySelector('[data-file-link="/work/c1/src/split.py"]')).not.toBeNull()
})

test('the newest-message shortcut focuses the last message in the transcript', () => {
  render()
  press('L', 'KeyL', { shiftKey: true }, box())
  const focused = document.activeElement as HTMLElement
  expect(focused.dataset.itemKind).toBe('text')
  expect(focused.textContent).toContain('Everything else looks ready.')
  expect(focused.tabIndex).toBe(-1)
})

test("a transcript card wears its extension's icon, found by extension id", () => {
  act(() => rememberExtensionIcons([{ extension: 'artifacts', icon: 'layers' }, { extension: 'artifacts', icon: 'search' }]))
  render()
  expect(container.querySelector('[data-note-card] [data-card-icon]')?.getAttribute('data-card-icon')).toBe('layers')
  act(() => forgetExtensionIcons())
  expect(container.querySelector('[data-note-card] [data-card-icon]')).toBeNull()
  expect(container.querySelector('[data-note-card] svg')).not.toBeNull()
})

test('the Shortcuts page lists Quote, the newest message, and the diff keys N and Shift+N', () => {
  act(() => root.render(wrap(<ShortcutsPage />)))
  const ids = shortcutActions().map((a) => a.id)
  expect(ids).toEqual(expect.arrayContaining(['quote', 'newestMessage']))
  expect(container.querySelector('[data-action="quote"]')?.textContent).toContain("Ctrl+'")
  expect(container.querySelector('[data-action="newestMessage"]')?.textContent).toContain('Ctrl+Shift+L')
  const fixed = container.querySelector('[data-fixed-keys]')!.textContent
  expect(fixed).toContain('Next problem')
  expect(fixed).toContain('Previous problem')
  expect(fixed).toContain('Shift+N')
})
