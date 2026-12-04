// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ClientMessage, ContextItem, WorkFolder } from '@kothar/core/shared'
import { AGENTS_SAVE_MS, ContextPanel } from './context-panel.tsx'
import { ConfirmDialog } from './controls.tsx'
import { contextReplied } from './context-saves.ts'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { useAttachments, type AttachmentDeps } from './chat/use-attachments.ts'
import { pendingOf, prunePending } from './pending-attachments.ts'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let sent: (ClientMessage & { requestId?: string })[]

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  localStorage.clear()
  sent = []
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  prunePending([])
  localStorage.clear()
})

const wrap = (children: ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={{ duration: 0 }}>
      <Tooltip.Provider delayDuration={0}>
        {children}
        <ConfirmDialog />
      </Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)

const space: ChatView = {
  id: 'space',
  name: 'Space',
  status: 'idle',
  items: [],
  folders: [],
  files: [],
} as unknown as ChatView
const OWN = '/garage/chats/space/AGENTS.md'
const agents = (text: string): ContextItem => ({ section: 'agents', path: OWN, from: 'space', enabled: true, text })

function renderPanel(items: ContextItem[] = []) {
  // Its card open, so its editor shows (cards start closed, showing a preview).
  localStorage.setItem('kothar.contextOpen', JSON.stringify([OWN]))
  act(() =>
    root.render(
      wrap(
        <ContextPanel
          chatId="space"
          items={items}
          chats={[space]}
          workFolder={{ defaultPath: '/w', canSandbox: true }}
          readOnly={false}
          connected
          send={(m) => sent.push(m)}
        />,
      ),
    ),
  )
}

const box = () => container.querySelector<HTMLTextAreaElement>('textarea[aria-label="AGENTS.md of Space"]')!
function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const writes = () => sent.filter((m) => m.type === 'context.write')
const status = () => box().parentElement!.querySelector('[role="status"]')?.textContent ?? ''
const reply = (error?: string) => act(() => contextReplied({ type: 'context.reply', requestId: writes().at(-1)!.requestId!, ...(error && { error }) }))
const buttonNamed = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)

describe('AGENTS.md saves itself (C-01)', () => {
  test('after a pause in typing, with Saving… and Saved inline', () => {
    vi.useFakeTimers()
    renderPanel([agents('OLD')])
    type(box(), 'NEW RULES')
    expect(writes()).toEqual([])
    act(() => vi.advanceTimersByTime(AGENTS_SAVE_MS))
    expect(writes()).toEqual([{ type: 'context.write', chatId: 'space', text: 'NEW RULES', base: 'OLD', requestId: expect.any(String) }])
    expect(status()).toBe('Saving…')
    reply()
    expect(status()).toBe('Saved')
    expect(localStorage.getItem(`kothar.agentsDraft.${OWN}`)).toBeNull()
  })

  test('at once when the editor goes away (another chat opened), without waiting for the pause', () => {
    renderPanel([agents('OLD')])
    type(box(), 'TYPED THEN SWITCHED')
    act(() => root.render(wrap(<div />)))
    expect(writes()).toEqual([{ type: 'context.write', chatId: 'space', text: 'TYPED THEN SWITCHED', base: 'OLD', requestId: expect.any(String) }])
  })

  test('at once as the page unloads', () => {
    renderPanel([agents('OLD')])
    type(box(), 'TYPED THEN CLOSED')
    act(() => void window.dispatchEvent(new Event('pagehide')))
    expect(writes().at(-1)?.text).toBe('TYPED THEN CLOSED')
  })

  test('an edit the core never confirmed comes back after a reload and saves again', () => {
    renderPanel([agents('OLD')])
    type(box(), 'NOT YET SAVED')
    act(() => root.unmount())
    root = createRoot(container)
    sent = []
    vi.useFakeTimers()
    renderPanel([agents('OLD')])
    expect(box().value).toBe('NOT YET SAVED')
    act(() => vi.advanceTimersByTime(AGENTS_SAVE_MS))
    expect(writes().at(-1)?.text).toBe('NOT YET SAVED')
  })

  test("a save's own echo isn't taken for an outside change", () => {
    vi.useFakeTimers()
    renderPanel([agents('OLD')])
    type(box(), 'A')
    act(() => vi.advanceTimersByTime(AGENTS_SAVE_MS))
    type(box(), 'AB')
    renderPanel([agents('A')])
    expect(buttonNamed('Keep mine')).toBeUndefined()
    expect(box().value).toBe('AB')
  })

  test('a change made outside under unsaved typing asks: Use theirs takes the file, Keep mine writes over it', () => {
    renderPanel([agents('OLD')])
    type(box(), 'MINE')
    renderPanel([agents('THEIRS')])
    expect(status()).toContain('Changed outside Kothar')
    expect(box().value).toBe('MINE')
    act(() => buttonNamed('Use theirs')!.click())
    expect(box().value).toBe('THEIRS')
    expect(buttonNamed('Keep mine')).toBeUndefined()

    type(box(), 'MINE AGAIN')
    renderPanel([agents('THEIRS 2')])
    act(() => buttonNamed('Keep mine')!.click())
    expect(writes().at(-1)?.text).toBe('MINE AGAIN')
    expect(box().value).toBe('MINE AGAIN')
  })

  test('a save the core refuses because the file changed outside asks, and Keep mine writes over what it says now', () => {
    vi.useFakeTimers()
    renderPanel([agents('OLD')])
    type(box(), 'MINE')
    act(() => vi.advanceTimersByTime(AGENTS_SAVE_MS))
    act(() => contextReplied({ type: 'context.reply', requestId: writes().at(-1)!.requestId!, error: 'Changed outside Kothar', current: 'EDITED ELSEWHERE' }))
    expect(status()).toContain('Changed outside Kothar')
    expect(box().value).toBe('MINE')
    act(() => buttonNamed('Keep mine')!.click())
    expect(writes().at(-1)).toMatchObject({ text: 'MINE', base: 'EDITED ELSEWHERE' })
  })

  test('a refused save says why inline and keeps the text', () => {
    vi.useFakeTimers()
    renderPanel([agents('OLD')])
    type(box(), 'RULES')
    act(() => vi.advanceTimersByTime(AGENTS_SAVE_MS))
    reply('Disk full')
    expect(box().parentElement!.textContent).toContain('Not saved: Disk full')
    expect(box().value).toBe('RULES')
    expect(localStorage.getItem(`kothar.agentsDraft.${OWN}`)).toContain('RULES')
  })
})

describe('a typed path (C-03)', () => {
  const field = () => container.querySelector<HTMLInputElement>('input[aria-label="Add a folder or file by path"]')!
  const adds = () => sent.filter((m) => m.type === 'context.add')

  test('stays in the field with the reason under it when the core refuses it, then clears once taken', async () => {
    renderPanel()
    type(field(), '/typo/folder')
    await act(async () => field().form!.requestSubmit())
    expect(adds()).toEqual([{ type: 'context.add', chatId: 'space', section: 'folders', path: '/typo/folder', requestId: expect.any(String) }])
    act(() => contextReplied({ type: 'context.reply', requestId: adds()[0]!.requestId!, error: '/typo/folder does not exist' }))
    expect(field().value).toBe('/typo/folder')
    expect(field().getAttribute('aria-invalid')).toBe('true')
    const error = document.getElementById(field().getAttribute('aria-describedby')!)!
    expect(error.textContent).toBe('/typo/folder does not exist')

    type(field(), '/real/folder')
    expect(field().getAttribute('aria-invalid')).toBeNull()
    await act(async () => field().form!.requestSubmit())
    act(() => contextReplied({ type: 'context.reply', requestId: adds()[1]!.requestId! }))
    expect(field().value).toBe('')
  })
})

describe('Esc in Settings (D-01, A-08)', () => {
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
  function renderSettings(page: SettingsPage, close = vi.fn()) {
    act(() =>
      root.render(
        wrap(
          <SettingsDialog
            open
            page={page}
            openPage={() => {}}
            close={close}
            engines={[]}
            accounts={[]}
            contextDefaults={{ agents: true, folders: true, files: true }}
            extensions={[]}
            modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
            workFolder={{ defaultPath: '/w', canSandbox: true } as WorkFolder}
            chooseWorkFolder={() => {}}
            connected
            send={(m) => sent.push(m)}
          />,
        ),
      ),
    )
    return close
  }
  const esc = (target: Element) =>
    act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })))

  test('while recording a shortcut, cancels the recording and leaves Settings open', () => {
    const close = renderSettings('general#section-shortcuts')
    const keys = dialog()!.querySelector<HTMLButtonElement>('button[aria-label^="Keys for"]')!
    act(() => keys.click())
    expect(keys.getAttribute('aria-pressed')).toBe('true')
    esc(keys)
    expect(keys.getAttribute('aria-pressed')).toBe('false')
    expect(close).not.toHaveBeenCalled()
    esc(keys)
    expect(close).toHaveBeenCalled()
  })

  test('in an empty new ACP agent closes the form, not Settings; with typing it asks first', async () => {
    const close = renderSettings('engines')
    act(() => buttonNamed('Add ACP agent')!.click())
    const form = () => dialog()!.querySelector<HTMLFormElement>('form[aria-label="Add ACP agent"]')
    esc(form()!.querySelector('input')!)
    await act(async () => {})
    expect(form()).toBeNull()
    expect(close).not.toHaveBeenCalled()

    act(() => buttonNamed('Add ACP agent')!.click())
    type(form()!.querySelector('input')!, 'Reviewer')
    esc(form()!.querySelector('input')!)
    await act(async () => {})
    const ask = document.querySelector('[role="alertdialog"]')!
    expect(ask.textContent).toContain('Discard this ACP agent?')
    act(() => [...ask.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!.click())
    await act(async () => {})
    expect(form()!.querySelector('input')!.value).toBe('Reviewer')
    expect(close).not.toHaveBeenCalled()
  })

  test('closing Settings over a form with typing asks first', async () => {
    const close = renderSettings('engines')
    act(() => buttonNamed('Add ACP agent')!.click())
    type(dialog()!.querySelector<HTMLInputElement>('form[aria-label="Add ACP agent"] input')!, 'Reviewer')
    act(() => dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close Settings"]')!.click())
    await act(async () => {})
    const ask = document.querySelector('[role="alertdialog"]')!
    expect(ask.textContent).toContain('Settings closes and what you typed is lost.')
    expect(close).not.toHaveBeenCalled()
    act(() => [...ask.querySelectorAll('button')].find((b) => b.textContent === 'Discard')!.click())
    await act(async () => {})
    expect(close).toHaveBeenCalled()
  })
})

describe("a chat's waiting files (B-04)", () => {
  const deps: AttachmentDeps = {
    upload: () => ({ done: new Promise(() => {}), abort: () => {} }) as unknown as ReturnType<AttachmentDeps['upload']>,
    drop: vi.fn(),
    confirm: async () => true,
  }
  let attach: (files: File[]) => Promise<void>
  function Composer({ chatId }: { chatId: string }) {
    const { pending, attach: take } = useAttachments(() => {}, undefined, deps, chatId)
    attach = take
    return <ul>{pending.map((p) => <li key={p.id}>{p.name}</li>)}</ul>
  }
  const names = () => [...container.querySelectorAll('li')].map((li) => li.textContent)

  test('stay with their chat across switching chats, and are kept for a reload', async () => {
    act(() => root.render(<Composer key="a" chatId="a" />))
    await act(async () => attach([new File(['hello'], 'notes.txt', { type: 'text/plain' })]))
    expect(names()).toEqual(['notes.txt'])
    act(() => root.render(<Composer key="b" chatId="b" />))
    expect(names()).toEqual([])
    act(() => root.render(<Composer key="a" chatId="a" />))
    expect(names()).toEqual(['notes.txt'])
    expect(deps.drop).not.toHaveBeenCalled()
    const stored = JSON.parse(localStorage.getItem('kothar.pendingAttachments')!)
    expect(stored.a.map((p: { name: string; base64: string }) => [p.name, p.base64])).toEqual([['notes.txt', btoa('hello')]])
    expect(pendingOf('a')).toHaveLength(1)
  })

  test("a deleted chat's files are let go", async () => {
    act(() => root.render(<Composer chatId="gone" />))
    await act(async () => attach([new File(['x'], 'x.txt', { type: 'text/plain' })]))
    act(() => root.render(<div />))
    expect(prunePending(['other']).map((p) => p.name)).toEqual(['x.txt'])
    expect(localStorage.getItem('kothar.pendingAttachments')).toBeNull()
  })
})
