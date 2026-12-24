// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import type { ClientMessage } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { rowOfLine, diffLines } from './diff-view.tsx'
import { ExtensionViewer } from './extension-view.tsx'
import { FileLinks, fileLinksChecked, forgetFileLinks } from './file-links.tsx'
import { Markdown } from './markdown.tsx'
import { isMac } from './shortcuts.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]
let scrolled: Element[]

beforeEach(() => {
  vi.useFakeTimers()
  forgetFileLinks()
  sent = []
  scrolled = []
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this)
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

function render(children: ReactNode, viewer: string | null = 'Open in Changes') {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <FileLinks.Provider value={{ chatId: 'c1', send: (m) => sent.push(m), connected: true, editor: 'Open in Zed', ...(viewer && { viewer }) }}>
              {children}
            </FileLinks.Provider>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  act(() => vi.advanceTimersByTime(50))
}
const linked = (viewer: string | null = 'Open in Changes') => {
  render(<Markdown className="a" text="Look at `src/a.ts:12`." />, viewer)
  act(() => fileLinksChecked({ type: 'files.checked', chatId: 'c1', paths: { 'src/a.ts': '/w/app/src/a.ts' } }))
  return host.querySelector<HTMLElement>('[data-file-link]')!
}
const viewerOpen = { type: 'file.open', chatId: 'c1', path: '/w/app/src/a.ts', line: 12, in: 'viewer' }

describe('a file link with a file opener', () => {
  test('a click and Enter open it in the opener, at its line', () => {
    const link = linked()
    act(() => link.click())
    act(() => link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(sent.slice(1)).toEqual([viewerOpen, viewerOpen])
  })

  test('⌘-click (Ctrl-click off a Mac) shows it in Finder instead', () => {
    const link = linked()
    act(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true, ...(isMac() ? { metaKey: true } : { ctrlKey: true }) })))
    expect(sent.at(-1)).toEqual({ type: 'reveal', path: '/w/app/src/a.ts' })
  })

  test('its menu offers the opener first, then the editor', () => {
    const link = linked()
    act(() => link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 })))
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(items.map((i) => i.textContent)).toEqual(['Open in Changes', 'Open in Zed', 'Open folder in Terminal', expect.stringMatching(/^Show in /), 'Copy path'])
    act(() => items[1]!.click())
    expect(sent.at(-1)).toEqual({ ...viewerOpen, in: 'editor' })
  })

  test('without an opener, a click opens the editor', () => {
    const link = linked(null)
    act(() => link.click())
    expect(sent.at(-1)).toEqual({ ...viewerOpen, in: 'editor' })
  })
})

describe('a file link outside the chat’s folders', () => {
  const pdf = '/Users/me/Downloads/Tax Reduction FINAL.pdf'
  const outsideLink = (outside = true) => {
    render(
      <>
        <Markdown className="a" text={`Saved [Tax Reduction FINAL.pdf](<${pdf}>) and ~/Downloads/gone.pdf.`} />
        <ConfirmDialog />
      </>,
    )
    expect(sent[0]).toMatchObject({ type: 'files.check', paths: expect.arrayContaining([pdf, '~/Downloads/gone.pdf']) })
    act(() =>
      fileLinksChecked({ type: 'files.checked', chatId: 'c1', paths: { [pdf]: pdf, '~/Downloads/gone.pdf': null }, ...(outside && { outside: [pdf] }) }),
    )
    return host.querySelector<HTMLElement>('[data-file-link]')
  }
  const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)

  test('is a link when the file exists; a missing one stays text', () => {
    const link = outsideLink()!
    expect(link.textContent).toBe('Tax Reduction FINAL.pdf')
    expect(link.dataset.outside).toBe('true')
    expect(host.querySelectorAll('[data-file-link]')).toHaveLength(1)
  })

  test('a click and Enter show it in Finder, and nothing opens', () => {
    const link = outsideLink()!
    act(() => link.click())
    act(() => link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    const reveal = { type: 'file.open', chatId: 'c1', path: pdf, in: 'finder' }
    expect(sent.slice(1)).toEqual([reveal, reveal])
  })

  test('Open asks first, and opens only on yes', async () => {
    const link = outsideLink()!
    act(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true, ...(isMac() ? { metaKey: true } : { ctrlKey: true }) })))
    expect(document.body.textContent).toContain('Open Tax Reduction FINAL.pdf?')
    expect(document.body.textContent).toContain("It's outside this chat's folders.")
    expect(sent).toHaveLength(1)
    await act(async () => button('Cancel')!.click())
    expect(sent).toHaveLength(1)
    act(() => link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 })))
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(items.map((i) => i.textContent)).toEqual([expect.stringMatching(/^Show in /), 'Open…', 'Copy path'])
    act(() => items[1]!.click())
    await act(async () => button('Open')!.click())
    expect(sent.slice(1)).toEqual([{ type: 'file.open', chatId: 'c1', path: pdf, outside: true }])
  })
})

const show = (view: ExtensionView, acted: ExtensionAction[] = []) =>
  act(() =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <ExtensionViewer view={view} act={(a) => acted.push(a)} />
      </Tooltip.Provider>,
    ),
  )

// A diff of a 60-line file with line 40 changed and 25 lines of context, so the lines around it fold.
const DIFF = [
  'diff --git a/cart.ts b/cart.ts',
  '--- a/cart.ts',
  '+++ b/cart.ts',
  '@@ -15,51 +15,51 @@',
  ...Array.from({ length: 25 }, (_, i) => ` line ${i + 15}`),
  '-line 40',
  '+line 40 changed',
  ...Array.from({ length: 20 }, (_, i) => ` line ${i + 41}`),
].join('\n')

describe('going to a line', () => {
  test('a diff opens the fold holding the line, marks its row and scrolls it into view', () => {
    show({ type: 'diff', key: 'cart', text: DIFF, comment: 'comment', fill: true, goTo: { key: 'g1', line: 20 } })
    const row = host.querySelector<HTMLElement>('[data-goto]')!
    expect(row.textContent).toContain('line 20')
    expect(scrolled).toEqual([row])
    expect(document.activeElement).toBe(row)
  })

  test('the same key scrolls once; a new key scrolls again', () => {
    const view = (key: string): ExtensionView => ({ type: 'diff', key: 'cart', text: DIFF, goTo: { key, line: 41 } })
    show(view('g1'))
    show(view('g1'))
    expect(scrolled).toHaveLength(1)
    show(view('g2'))
    expect(scrolled).toHaveLength(2)
  })

  test('a line the diff doesn’t show goes to the nearest one it does', () => {
    const lines = diffLines(DIFF)
    expect(lines[rowOfLine(lines, 3)!]!.new).toBe(15)
    expect(lines[rowOfLine(lines, 99)!]!.new).toBe(60)
  })

  test('a code view marks the line and moves its window to a line past maxLines', () => {
    const text = Array.from({ length: 100 }, (_, i) => `row ${i + 1}`).join('\n')
    show({ type: 'code', text, lineNumbers: true, maxLines: 20, goTo: { key: 'g1', line: 80 } })
    const row = host.querySelector<HTMLElement>('[data-goto]')!
    expect(row.textContent).toContain('row 80')
    expect(scrolled).toEqual([row])
    expect(host.textContent).toContain('69 earlier lines')
    expect(host.textContent).toContain('11 more lines')
  })
})
