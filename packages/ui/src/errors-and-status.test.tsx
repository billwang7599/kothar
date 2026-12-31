// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ClientMessage, ContextItem } from '@kothar/core/shared'
import { setToastSink, type ToastRequest } from './controls.tsx'
import { contextReplied } from './context-saves.ts'
import { FoldersBody } from './chat/folders-body.tsx'
import { FoldersPanelBody, SpaceFolders } from './chat/space-folders.tsx'
import { errorReason, errorWords } from './chat/error-words.ts'
import { ItemView } from './chat/transcript-items.tsx'
import { PermissionPrompt } from './chat/permission.tsx'
import { QuestionCard } from './chat/question.tsx'
import { MarketplaceDialog, type Market } from './marketplace.tsx'
import type { ChatView, Item, Permission } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
// The folders panel's body loads late (late.ts); in before any test opens the panel.
beforeAll(async () => void (await FoldersPanelBody.late.start()))

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setToastSink(undefined)
})

const chat: ChatView = {
  id: 'c1',
  name: 'Payments API',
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

function show(node: ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const item = (shown: Item, view: Partial<ChatView> = {}) => {
  const viewed = { ...chat, items: [shown], ...view }
  show(<ItemView item={shown} chat={viewed} contextItems={[]} connected send={() => {}} />)
}

const OVERLOAD = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"},"request_id":"req_1"}'

describe('a turn error in plain words', () => {
  test.each([
    ["You've hit your limit · resets 6pm", undefined, 'rate_limit'],
    [OVERLOAD, undefined, 'overloaded'],
    ['fetch failed: getaddrinfo ENOTFOUND api.anthropic.com', undefined, 'network'],
    ['Invalid API key · Please run /login', undefined, 'signIn'],
    ['prompt is too long: 212000 tokens > 200000 maximum', undefined, 'tooLong'],
    ['Something odd', 'overloaded', 'overloaded'],
    ['Interrupted', 'interrupted', 'interrupted'],
    ['Kothar quit during this turn', undefined, 'other'],
  ] as const)('%s reads as %s', (text, kind, reason) => {
    expect(errorReason(text, kind)).toBe(reason)
  })

  test('a known kind leads with a sentence and keeps the engine text as details', () => {
    expect(errorWords(OVERLOAD)).toEqual({ sentence: expect.stringContaining('having trouble'), details: OVERLOAD })
  })

  test('a short unknown error shows as it is, and a long or JSON one gets a sentence', () => {
    expect(errorWords('Kothar quit during this turn')).toEqual({ sentence: 'Kothar quit during this turn' })
    // An engine that quit: its exit code is for Details.
    const quit = 'Codex stopped unexpectedly (exit code 1).'
    expect(errorWords(quit)).toEqual({ sentence: 'Codex stopped unexpectedly. Try again.', details: quit })
    expect(errorWords(quit, undefined, undefined, undefined, true)).toEqual({ sentence: 'Codex stopped unexpectedly.', details: quit })
    const long = `Claude Code exited with code 1: ${'x'.repeat(200)}`
    expect(errorWords(long)).toEqual({ sentence: 'Your AI stopped with an error. Try again, or pick another model.', details: long })
  })

  test('the transcript shows the sentence, folds the raw text under Details with a Copy button', () => {
    item({ kind: 'error', text: OVERLOAD })
    expect(container.textContent).toContain('Your AI is having trouble right now.')
    const details = container.querySelector('details')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')!.textContent).toBe('Details')
    expect(details.querySelector('pre')!.textContent).toBe(OVERLOAD)
    expect(details.querySelector('button[aria-label="Copy error"]')).not.toBeNull()
  })

  test('a usage limit reads muted, with no advice to retry; an error the user must act on stays red', () => {
    item({ kind: 'error', text: "You've hit your limit · resets 5am", errorKind: 'rate_limit' })
    const line = [...container.querySelectorAll('div')].find((d) => d.textContent === 'You’ve reached your usage limit.')!
    expect(line.className).toContain('text-muted')
    expect(line.className).not.toContain('text-red')
    expect(container.textContent).not.toMatch(/try again/i)
    act(() => root.unmount())
    root = createRoot(container)
    item({ kind: 'error', text: 'Invalid API key · Please run /login' })
    const red = [...container.querySelectorAll('span')].find((d) => d.textContent?.startsWith('Your AI needs you to sign in'))!.parentElement!
    expect(red.className).toContain('text-red')
  })

  test('an error arriving in a live turn is announced; one loaded from history is not', () => {
    const error: Item = { kind: 'error', text: 'fetch failed' }
    item(error, { status: 'running' })
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Lost the connection')
    act(() => root.unmount())
    root = createRoot(container)
    item(error, { status: 'idle' })
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  test('the user’s own Stop says so; a stop that wasn’t theirs, or that the log can’t tell, doesn’t', () => {
    const stopped = { kind: 'error', text: 'Interrupted', errorKind: 'interrupted' } as const
    item({ ...stopped, byUser: true })
    expect(container.textContent).toBe('You stopped this')
    item(stopped)
    expect(container.textContent).toBe('Interrupted')
  })

  test('Interrupted stays a quiet word', () => {
    item({ kind: 'error', text: 'Interrupted', errorKind: 'interrupted' })
    expect(container.textContent).toBe('Interrupted')
    expect(container.querySelector('details')).toBeNull()
  })
})

describe('thinking says whether it is still arriving', () => {
  const thinking: Item = { kind: 'thinking', text: 'Checking the reset flow' }
  test('Thinking… while it is the newest item of a running turn, with its newest line beside it', () => {
    item(thinking, { status: 'running' })
    expect(container.querySelector('button')!.textContent).toBe('Thinking…Checking the reset flow')
    expect(container.querySelector('[data-thought-line]')!.textContent).toBe('Checking the reset flow')
  })
  test('Thought for 3s once it is over, timed from when it was seen arriving (it no longer vanishes as the turn ends)', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(10_000)
      const first: Item = { kind: 'thinking', text: 'Timing the first chunk' }
      item(first, { id: 'timed', status: 'running' })
      vi.setSystemTime(13_000)
      const grown: Item = { kind: 'thinking', text: 'Timing the first chunk, then the last' }
      item(grown, { id: 'timed', status: 'running' })
      vi.setSystemTime(40_000)
      item(grown, { id: 'timed', status: 'idle' })
      expect(container.querySelector('button')!.textContent).toBe('Thought for 3s')
    } finally {
      vi.useRealTimers()
    }
  })
  test('Thought once something follows it', () => {
    const tool: Item = { kind: 'tool', toolId: 't1', name: 'Bash', summary: 'ls', state: 'waiting', output: '' }
    show(<ItemView item={thinking} chat={{ ...chat, status: 'waiting', items: [thinking, tool] }} contextItems={[]} connected send={() => {}} />)
    expect(container.querySelector('button')!.textContent).toBe('Thought')
  })
})

describe('tool rows and cards say their state in sentence case', () => {
  test('a tool row waiting on its card says Waiting for approval', () => {
    item({ kind: 'tool', toolId: 't1', name: 'Bash', summary: 'ls', state: 'waiting', output: '' }, { status: 'waiting' })
    expect(container.textContent).toContain('Waiting for approval')
    expect(container.textContent).not.toContain('waiting for approval')
  })

  const permission: Permission = { requestId: 'r1', name: 'Bash', toolKind: 'shell', summary: 'ls', input: {}, outcome: 'pending' }
  test.each([
    ['running', 'Waiting for approval'],
    ['stopping', 'Stopping…'],
    ['idle', 'Not answered · the reply ended first'],
  ] as const)('an approval card the chat is %s on says %s', (status, words) => {
    show(<PermissionPrompt permission={permission} chat={{ ...chat, status }} connected send={() => {}} />)
    expect(container.textContent).toContain(words)
    expect(container.textContent).not.toContain('Pending')
  })

  test('a question whose turn ended says it was not answered', () => {
    const question = { kind: 'question', requestId: 'q1', outcome: 'pending', questions: [{ question: 'Which?', options: [{ label: 'A' }] }] }
    show(<QuestionCard item={question as Extract<Item, { kind: 'question' }>} chat={chat} connected send={() => {}} />)
    expect(container.textContent).toContain('Not answered · the reply ended first')
  })
})

const path = (section: 'folders' | 'files', p: string, more: Partial<ContextItem> = {}): ContextItem => ({
  section,
  path: p,
  from: 'c1',
  text: '',
  ...more,
})
// Rows start closed; open them, as a click would, so what they hold shows.
const opened = (items: ContextItem[]) => (localStorage.setItem('kothar.contextOpen', JSON.stringify(items.map((i) => i.path))), items)
const panel = (items: ContextItem[], extra: Record<string, unknown> = {}) => ({
  chat,
  items: opened(items),
  chats: [chat],
  readOnly: false,
  connected: true,
  send: () => {},
  ...extra,
})
// The folder button's panel, opened as a click on it does.
const openPanel = () => {
  const trigger = container.querySelector<HTMLButtonElement>('[data-space-folders-button]')!
  act(() => {
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    trigger.click()
  })
  return document.querySelector<HTMLElement>('[data-space-folders]')!
}

describe('context items gone from disk', () => {
  const items = [
    path('folders', '/p/design-notes', { mode: 'edit' }),
    path('folders', '/p/old-mockups', { missing: true }),
    path('files', '/p/launch-checklist.md', { missing: true }),
  ]

  test('show Not found, a count in their heading, no Mode or Terminal, and keep Remove', () => {
    show(<FoldersBody {...panel(items)} />)
    expect(container.querySelector('h2')!.textContent).toBe('Folders and files · 2 not found')
    expect(container.textContent!.match(/Not found/g)).toHaveLength(2)
    expect(container.querySelector('[aria-label="Open /p/old-mockups in Terminal"]')).toBeNull()
    expect(container.querySelector('[aria-label="Open /p/design-notes in Terminal"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Remove /p/old-mockups"]')).not.toBeNull()
    const card = (name: string) => [...container.querySelectorAll('[data-path-row]')].find((c) => c.textContent!.includes(name))!
    expect(card('design-notes').textContent).toContain('Edit in place')
    expect(card('old-mockups').textContent).not.toContain('Edit in place')
    expect(card('old-mockups').textContent).not.toContain('No AGENTS.md')
  })
})

describe('a folder or file dropped on the folders panel that the chat refuses', () => {
  const desktop = { pickFolder: async () => null, pickFiles: async () => [], pathForFile: (f: File) => `/gone/${f.name}` }
  const drop = (target: Element, name: string) => {
    const file = new File(['x'], name)
    const dataTransfer = {
      types: ['Files'],
      items: [{ kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: false }) }],
    }
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.assign(event, { dataTransfer })
    act(() => target.dispatchEvent(event))
  }

  test('shows the error inline, naming the file, until it is dismissed; no toast', () => {
    const sent: (ClientMessage & { requestId?: string })[] = []
    const toasts: ToastRequest[] = []
    setToastSink((t) => toasts.push(t))
    Element.prototype.scrollIntoView = vi.fn()
    show(<SpaceFolders {...panel([], { send: (m: ClientMessage) => sent.push(m), pickers: desktop })} />)
    drop(openPanel(), 'budget.xlsx')
    const asked = sent.find((m) => m.type === 'context.add')!
    act(() => contextReplied({ type: 'context.reply', requestId: asked.requestId!, error: "/gone/budget.xlsx doesn't exist." }))
    const alert = document.querySelector('[data-space-folders] [role="alert"]')!
    expect(alert.textContent).toContain("Couldn't add budget.xlsx. /gone/budget.xlsx doesn't exist.")
    expect(toasts).toEqual([])
    act(() => alert.querySelector<HTMLButtonElement>('button[aria-label="Dismiss the error about budget.xlsx"]')!.click())
    expect(document.querySelector('[data-space-folders] [role="alert"]')).toBeNull()
  })

  test('scrolls the error into view once, as it appears, and not again on a redraw', () => {
    const sent: (ClientMessage & { requestId?: string })[] = []
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    const draw = (items: ContextItem[]) => show(<SpaceFolders {...panel(items, { send: (m: ClientMessage) => sent.push(m), pickers: desktop })} />)
    draw([])
    drop(openPanel(), 'budget.xlsx')
    const asked = sent.find((m) => m.type === 'context.add')!
    act(() => contextReplied({ type: 'context.reply', requestId: asked.requestId!, error: 'Gone.' }))
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(scrolled.mock.contexts[0]).toBe(document.querySelector('[data-space-folders] [role="alert"]'))
    expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' })
    draw([{ section: 'files', path: '/p/a.md', from: 'c1', text: 'a' }])
    expect(document.querySelector('[data-space-folders] [role="alert"]')).not.toBeNull()
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  test('a refusal for a drop on the closed folder button is a toast instead', () => {
    const sent: (ClientMessage & { requestId?: string })[] = []
    const toasts: ToastRequest[] = []
    setToastSink((t) => toasts.push(t))
    show(<SpaceFolders {...panel([], { send: (m: ClientMessage) => sent.push(m), pickers: desktop })} />)
    drop(container.querySelector('[data-space-folders-button]')!, 'budget.xlsx')
    const asked = sent.find((m) => m.type === 'context.add')!
    act(() => contextReplied({ type: 'context.reply', requestId: asked.requestId!, error: 'Gone.' }))
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(toasts.map((t) => t.message)).toEqual(["Couldn't add budget.xlsx. Gone."])
  })
})

describe('the Marketplace offline', () => {
  const market = (installed: Market['installed']): Market => ({
    catalog: { error: "Couldn't reach the marketplace: fetch failed" },
    installed,
    marketFailures: {},
  }) as unknown as Market

  test('says what happened and what still works, folds the cause, and offers Try again', () => {
    const sent: ClientMessage[] = []
    const installed = [{ kind: 'theme', id: 'nord', name: 'Nord', version: '1.0.0', source: 'marketplace', tag: 'v1.0.0' }]
    const open = () =>
      show(<MarketplaceDialog open startKind="theme" close={() => {}} market={market(installed as Market['installed'])} connected send={(m) => sent.push(m)} />)
    open()
    open()
    const alert = document.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain("Couldn't reach the Marketplace. Check your connection and try again. What's installed is listed below.")
    expect(alert.querySelector('details p')!.textContent).toBe('fetch failed')
    sent.length = 0
    act(() => [...alert.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!.click())
    expect(sent).toEqual([{ type: 'marketplace.list' }])
  })

  test("doesn't say what's installed is listed when nothing is", () => {
    const open = () => show(<MarketplaceDialog open close={() => {}} market={market([])} connected send={() => {}} />)
    open()
    open()
    expect(document.querySelector('[role="alert"]')!.textContent).not.toContain("What's installed")
  })
})
