// @vitest-environment jsdom
// A phone, from the first import on (BY_FINGER and NO_HOVER are read once at load, so matchMedia answers as a phone
// before anything imports layout.ts): fair finger squares, code blocks' corner buttons in their top line, popups that
// fill the window with only their ✕, and no key hints. DESIGN.md → Touch.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.hoisted(() => {
  const PHONE = ['(pointer: coarse)', '(hover: none)', '(hover: none) and (pointer: coarse)']
  const matchMedia = (query: string) => ({ matches: PHONE.includes(query) || query.startsWith('(pointer: coarse) and ((max-width'), media: query, addEventListener() {}, removeEventListener() {} })
  Object.assign(globalThis, { matchMedia, IS_REACT_ACT_ENVIRONMENT: true })
})

const { CopyButton } = await import('./controls.tsx')
const { Markdown } = await import('./markdown.tsx')
const { PopupFrame } = await import('./extension-popups.tsx')
const { PANEL_HEAD } = await import('./shared-classes.ts')
const { followKeyboard } = await import('./viewport.ts')
const { Composer } = await import('./chat/composer.tsx')
const { ExtensionViewer } = await import('./extension-view.tsx')
const { WELCOME } = await import('./setup-screen.tsx')
const { MoreMenu } = await import('./menu.tsx')

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (node: React.ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

test('every Copy takes a finger’s 44 px around it (touch-hit), as the ⋯ beside it does', () => {
  render(<CopyButton text="x" label="Copy reply" />)
  expect(container.querySelector('button[aria-label="Copy reply"]')!.classList).toContain('touch-hit')
})

test('a code block’s corner buttons sit in its top line, one or many lines, named or not, 44 px apart', () => {
  render(<Markdown className="a" text={'```\nnpm test -- src/invoices/render-table.test.ts --coverage\n```'} />)
  const block = container.querySelector<HTMLElement>('.code-block')!
  // No compact one-line row, where the buttons would sit over the code itself.
  expect(block.hasAttribute('data-one-line')).toBe(false)
  expect(block.hasAttribute('data-labelled')).toBe(true)
  expect(block.querySelector('[data-code-label]')).not.toBeNull()
  const copy = block.querySelector<HTMLElement>('button[aria-label="Copy code"]')!
  expect(copy.classList).toContain('top-2')
  expect(copy.style.right).toBe('6px')
})

test('an Actions button shows no keys: there are none to press', () => {
  render(<ExtensionViewer view={{ type: 'actions', items: [{ label: 'Copy', action: { name: 'copy' } }] }} act={() => {}} />)
  const button = container.querySelector('[data-actions-button]')!
  expect(button.textContent).toBe('Actions')
  expect(button.querySelector('kbd')).toBeNull()
})

test('the opening screen says to tap: there is no key to press', () => {
  expect(WELCOME.prompt).toBe('Tap to continue')
})

test('a header’s icon buttons sit 44 px apart on a touch screen (24 px buttons, gap-20)', () => {
  expect(PANEL_HEAD).toContain('gap-20')
  expect(PANEL_HEAD).not.toContain('gap-4')
})

test('a popup on a phone fills the window, padded clear of the safe area, with only its ✕: no Expand, no resize corner', async () => {
  render(
    <PopupFrame id="settings" title="Settings" onClose={() => {}}>
      <p>Pages</p>
    </PopupFrame>,
  )
  const popup = await vi.waitFor(() => document.querySelector<HTMLElement>('[data-popup]')!)
  expect(popup.classList).toContain('inset-0')
  expect(popup.classList).not.toContain('rounded-xl')
  expect(popup.style.padding).toContain('var(--root-inset')
  expect(popup.querySelector('[aria-label^="Maximise"]')).toBeNull()
  expect(popup.querySelector('[aria-label^="Resize"]')).toBeNull()
  expect(popup.querySelector('[aria-label="Close Settings"]')).not.toBeNull()
})

test('the keyboard and safe-area inset is written for popups too (--root-inset), with #root’s', () => {
  const listeners: (() => void)[] = []
  const view = { height: 500, offsetTop: 0, addEventListener: (_: string, f: () => void) => listeners.push(f) }
  const set = vi.fn()
  const page = { style: { setProperty: vi.fn() } }
  followKeyboard({ innerHeight: 844, visualViewport: view as unknown as VisualViewport, matchMedia: () => ({ matches: true }) }, { style: { setProperty: set } }, page)
  expect(set).toHaveBeenCalledWith('inset', expect.stringContaining('344px'))
  expect(page.style.setProperty).toHaveBeenCalledWith('--root-inset', set.mock.calls[0]![1])
})

test('the message box never talks about keys on a touch screen: only what the chat is doing, or what typing does', () => {
  const draw = (chat: object, props: object = {}) => {
    const all = {
      chat: { id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, items: [], draft: '', queue: [], ...chat },
      connected: true, pending: [], canSend: false, canQueue: true, canChange: false, steers: false, questionWaits: false,
      menu: { value: undefined, choices: [], levels: [], runnable: true },
      unattach() {}, attach: async () => {}, setModel() {}, stop() {}, submit: () => true, interrupt() {}, ...props,
    }
    render(<Composer {...(all as unknown as React.ComponentProps<typeof Composer>)} />)
    const box = container.querySelector('textarea')!
    return box.getAttribute('aria-placeholder') ?? box.placeholder
  }
  expect(draw({ status: 'idle' }, { canSend: true })).toBe('Message')
  expect(draw({ status: 'running' })).toBe('Working…')
  expect(draw({ status: 'running' }, { steers: true })).toBe('Type to add to this turn')
  expect(draw({ status: 'stopping' })).toBe('Stopping…')
  expect(draw({ status: 'waiting' })).toBe('Waiting for your approval…')
  expect(draw({ status: 'waiting' }, { waitsOn: 'connection' })).toBe('Waiting for the connection…')
  expect(draw({ status: 'waiting' }, { waitsOn: 'paused' })).toBe('Paused.')
  expect(draw({ status: 'idle' }, { connected: false })).toBe('Reconnecting to Kothar…')
})

test('by touch Stop stays beside Send while a reply runs and a draft is typed, as there’s no Esc to stop with', () => {
  const stop = vi.fn()
  const draw = (chat: object, props: object = {}) => {
    const all = {
      chat: { id: 'beside', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, items: [], draft: '', queue: [], ...chat },
      connected: true, pending: [], canSend: false, canQueue: true, canChange: false, steers: false, questionWaits: false,
      menu: { value: undefined, choices: [], levels: [], runnable: true },
      unattach() {}, attach: async () => {}, setModel() {}, stop, submit: () => true, interrupt() {}, ...props,
    }
    render(<Composer {...(all as unknown as React.ComponentProps<typeof Composer>)} />)
  }
  const type = (text: string) =>
    act(() => {
      const box = container.querySelector('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text)
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const round = () => [...container.querySelectorAll<HTMLButtonElement>('[data-send-or-stop]')]
  const names = () => round().map((b) => b.textContent)
  localStorage.clear()
  draw({ status: 'running' })
  // Nothing typed: one button, Stop, as with a mouse.
  expect(names()).toEqual(['Stop'])
  type('and the tests')
  expect(names()).toEqual(['Stop', 'Send'])
  expect(round().every((b) => b.classList.contains('touch-hit') && !b.disabled)).toBe(true)
  act(() => round()[0]!.click())
  expect(stop).toHaveBeenCalledOnce()
  // Sent: Send stays greyed for its moment, with Stop still where it was, so a second tap on Send never stops.
  act(() => round()[1]!.click())
  expect(names()).toEqual(['Stop', 'Send'])
  expect(round()[1]!.disabled).toBe(true)
  expect(stop).toHaveBeenCalledOnce()
  // While stopping it's the force stop, by its own name.
  draw({ status: 'stopping' })
  type('more')
  expect(names()).toEqual(['Stopping…', 'Send'])
  // Nothing runs, nothing to stop, or the window can't reach Kothar: Send alone.
  draw({ status: 'idle' }, { canSend: true })
  expect(names()).toEqual(['Send'])
  draw({ status: 'waiting' }, { waitsOn: 'you' })
  expect(names()).toEqual(['Send'])
  draw({ status: 'running' }, { connected: false })
  expect(names()).toEqual(['Send'])
})

test('a ⋯ entry that’s off says why under its name, as no hover brings it up', () => {
  render(<MoreMenu label="More for General" items={[{ label: 'Rename', run: () => {} }, { label: 'Archive', disabled: 'This is your only active space.', run: () => {} }]} />)
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="More for General"]')!.click())
  expect([...document.querySelectorAll('[role=option]')].map((o) => o.textContent)).toEqual(['Rename', 'ArchiveThis is your only active space.'])
})
