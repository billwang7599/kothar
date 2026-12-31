// @vitest-environment jsdom
import type { TurnErrorKind } from '@kothar/extension-api'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { until } from '@kothar/core/test-wait'
import { ExtensionViewer as LateExtensionViewer } from './extension-viewer.tsx'
import { Chat, FOLLOW_PX, JUMP_BELOW_PX, PIN_TOP_PX, resetChatForTests, roomBelow } from './chat.tsx'
import { comeBack } from './chat/come-back.ts'
import { RECONNECTING_PLACEHOLDER, WAITS_ON_YOU_WORDS } from './chat/composer.tsx'
import { ConfirmDialog, JUMP_LANE_PX, resetControlsForTests, setToastSink, type ToastRequest } from './controls.tsx'
import { inboxEntries } from './inbox.ts'
import { PERMISSIONS } from './context-panel.tsx'
import { NO_TABS } from './right-sidebar.tsx'
import { DRAFT_SAVE_MS, resetDraftsForTests } from './drafts.ts'
import { resetClockForTests } from './elapsed.ts'
import { resetPopupsForTests } from './extension-popups.tsx'
import { reloadFolded } from './folded.ts'
import { reloadColumnPx } from './layout.ts'
import { clearParsedForTests } from './markdown.tsx'
import { reloadPanelWidths } from './panel-width.tsx'
import { reloadTokenCounts } from './token-counts.ts'
import { resetCardsInView } from './chat/cards-in-view.ts'
import { resetChangesLine } from './chat/changes-line.tsx'
import { forgetHeights } from './chat/row-heights.ts'
import { prunePending } from './pending-attachments.ts'
import { forgetFolds } from './chat/folds.ts'
import { currentDock, currentPopup, openDock, openPopup, panelOverDock, resetDocks, rightColumn, widenDock } from './panel-tab.ts'
import { showPaths } from './paths.ts'
import { bindings, formatBinding, isMac, parseBinding } from './shortcuts.ts'
import { resetReveals } from './smooth.ts'
import { stubResizeObserver, fakeClock } from './test-layout.ts'
import { reloadSteps, showReportsByDefault, showStepsByDefault, showStepsIn } from './steps.ts'
import { ChatNav } from './sidebar.tsx'
import { Progress as SignInProgress } from './sign-in-again.tsx'
import { openSpaceItem, openSubagentItem, SPACE_GONE, SUBAGENT_CLOSED } from './chat/transcript-items.tsx'
import {
  PERMISSION_SWITCHES,
  type ChatEntry,
  type ClientMessage,
  type ComposerToggleInfo,
  type AccountLimits,
  type EngineAccounts,
  type ContextItem,
  type EngineInfo,
  type ModelLists,
  type ToolKind,
  type WorkFolder,
} from '@kothar/core/shared'
import { CUT_OFF_BY_RESTART_START } from '@kothar/core/shared'
import type { ChatView, Item } from './state.ts'
import { FoldersPanelBody } from './chat/space-folders.tsx'
import { showInbox } from './inbox-shown.ts'

// Extension panels load late (extension-viewer.tsx); these tests draw them with their code already in.
beforeAll(async () => void (await LateExtensionViewer.late.start()))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const USER: Item = { kind: 'user', text: 'Hi' }
type Tool = Extract<Item, { kind: 'tool' }>
const tool = (state: Tool['state'], output = '', change: Partial<Tool> = {}): Item => ({
  kind: 'tool',
  toolId: 't1',
  name: 'Bash',
  summary: 'ls',
  state,
  output,
  ...change,
})

const VIEW_PX = 500
const page = { scrollHeight: 2000 }
const tops = new WeakMap<Element, number>()
const sizes = {
  scrollHeight: { configurable: true, get: () => page.scrollHeight },
  clientHeight: { configurable: true, get: () => VIEW_PX },
  scrollTop: {
    configurable: true,
    get(this: Element) {
      return tops.get(this) ?? 0
    },
    set(this: Element, top: number) {
      tops.set(this, Math.max(0, Math.min(top, page.scrollHeight - VIEW_PX)))
    },
  },
}
let layoutChanged: () => Promise<void>
let root: Root
let container: HTMLElement

// The folders panel's body loads late (late.ts); in before any test opens the panel.
beforeAll(async () => void (await FoldersPanelBody.late.start()))
beforeAll(async () => void (await SignInProgress.late.start()))

// In a chat, not on the Inbox, where a window opens.
beforeEach(() => showInbox(false))
beforeEach(() => {
  page.scrollHeight = 2000
  resetReveals()
  Object.defineProperties(HTMLElement.prototype, sizes)
  HTMLElement.prototype.scrollTo = vi.fn()
  layoutChanged = stubResizeObserver({ rect: () => ({ width: 700 }) })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(async () => {
  act(() => root.unmount())
  container.remove()
  // A menu still open hands the cursor back a tick later: now, with no message box there, not in the next test's.
  await new Promise((resolve) => setTimeout(resolve, 0))
  forgetFolds()
  prunePending([])
  // Each test starts as a fresh window would: no draft typed into c1 by an earlier test (a draft changes the box's
  // placeholder, its shimmer and what Shift+Tab does), nothing saved, and every store that caches what it saved reread.
  resetDraftsForTests()
  localStorage.clear()
  act(() => {
    reloadSteps()
    reloadFolded()
    reloadColumnPx()
    reloadPanelWidths()
    reloadTokenCounts()
    resetDocks()
    resetPopupsForTests()
    resetControlsForTests()
  })
  resetChatForTests()
  resetCardsInView()
  resetChangesLine()
  forgetHeights()
  clearParsedForTests()
  resetClockForTests()
  setToastSink()
  vi.unstubAllGlobals()
  delete (navigator as unknown as Record<string, unknown>).clipboard
  for (const key of [...Object.keys(sizes), 'scrollTo']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
})

type RenderOptions = {
  lost?: boolean
  workFolder?: Partial<WorkFolder>
  contextOpen?: boolean
  contextItems?: ContextItem[]
  folder?: string
  chats?: ChatView[]
  select?: (chatId: string) => void
  steering?: boolean
  engines?: EngineInfo[]
  modelLists?: ModelLists
  extensionUi?: ComponentProps<typeof Chat>['extensionUi']
  detailViews?: ComponentProps<typeof Chat>['detailViews']
  accounts?: EngineAccounts
  openSettings?: (page?: string) => void
  connected?: boolean
  connectivity?: ComponentProps<typeof Chat>['connectivity']
}

const viewOf = (chat: Partial<ChatView>): ChatView => ({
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
    ...chat,
})

function render(chat: Partial<ChatView>, send: (m: ClientMessage) => void = () => {}, options: RenderOptions = {}) {
  const view = viewOf(chat)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Chat
              chat={view}
              folder={options.folder}
              chats={[view, ...(options.chats ?? [])]}
              select={options.select}
              engines={
                options.engines ?? [
                  { id: 'fake', enabled: true, installed: true, signedIn: true, ...(options.steering && { steering: true }) },
                ]
              }
              modelLists={options.modelLists}
              extensionUi={options.extensionUi}
              detailViews={options.detailViews}
              connected={options.connected ?? true}
              lost={options.lost}
              connectivity={options.connectivity}
              send={send}
              accounts={options.accounts}
              openSettings={options.openSettings ?? (() => {})}
              sidebarOpen
              toggleSidebar={() => {}}
              contextOpen={options.contextOpen ?? false}
              contextItems={options.contextItems}
              contextOverlay={false}
              toggleContext={() => {}}
              columnPx={720}
              notify={() => {}}
              workFolder={{ defaultPath: '/work', canSandbox: true, ...options.workFolder }}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const working = () => container.querySelector<HTMLElement>('[data-working]')

/** Takes over animation frames and the clock; returns a function that runs `times` frames of 16ms. */
function driveFrames() {
  let now = 0
  const frames = new Map<number, FrameRequestCallback>()
  let next = 1
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => (frames.set(next, callback), next++))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  return (times = 1) => {
    for (let i = 0; i < times; i++) {
      now += 16
      const due = [...frames.values()]
      frames.clear()
      act(() => due.forEach((callback) => callback(now)))
    }
  }
}
const replyText = () => [...container.querySelectorAll('.markdown')].at(-1)?.textContent ?? ''
const LONG_REPLY = 'Here is what I found after reading the code, in a few short sentences.'

test('a streamed reply types out, and carries on from there when it becomes the finished reply', () => {
  const frame = driveFrames()
  render({ status: 'running', items: [USER] })
  render({ status: 'running', items: [USER], draft: LONG_REPLY.slice(0, 40) })
  expect(replyText()).toBe('')
  frame(5)
  const typed = replyText().length
  expect(typed).toBeGreaterThan(0)
  expect(typed).toBeLessThan(40)
  render({ status: 'idle', items: [USER, { kind: 'text', text: LONG_REPLY }] })
  expect(replyText().length).toBe(typed)
  frame(200)
  expect(replyText()).toBe(LONG_REPLY)
  vi.restoreAllMocks()
})

test('a reply that arrives whole while the chat is open types out too, but history shows at once', () => {
  const frame = driveFrames()
  render({ status: 'idle', items: [USER, { kind: 'text', text: 'Earlier reply' }] })
  expect(replyText()).toBe('Earlier reply')
  const before: Item[] = [USER, { kind: 'text', text: 'Earlier reply' }, tool('done', 'a.txt')]
  render({ status: 'running', items: before })
  render({ status: 'running', items: [...before, { kind: 'text', text: LONG_REPLY }] })
  expect(replyText().length).toBeLessThan(LONG_REPLY.length)
  frame(200)
  expect(replyText()).toBe(LONG_REPLY)
  vi.restoreAllMocks()
})

test('a finished reply still being typed out keeps its shape: no code block that grows, no raw marks, then the whole of it', () => {
  const frame = driveFrames()
  const text = 'Run **these two** commands:\n\n```sh\nnpm ci\nnpm test\n```'
  render({ status: 'running', items: [USER] })
  // The engine has finished, so this is the reply's own row from its first letter on.
  render({ status: 'idle', items: [USER, { kind: 'text', text }] })
  const shapes = new Set<string>()
  let raw = 0
  for (let i = 0; i < 200; i++) {
    frame()
    const reply = [...container.querySelectorAll('.markdown')].at(-1)!
    if (reply.textContent!.includes('*') || reply.textContent!.includes('`')) raw++
    const code = reply.querySelector('pre')
    if (code) shapes.add(code.closest('[data-one-line]') ? 'one line' : 'block')
  }
  expect(raw).toBe(0)
  expect([...shapes]).toEqual(['block'])
  expect(replyText()).toContain('Run these two commands:')
  expect(replyText()).toContain('npm test')
  vi.restoreAllMocks()
})

test('a reply that arrives partway through a frame starts from nothing, never with nearly all of it for a frame', () => {
  const frame = driveFrames()
  render({ status: 'running', items: [USER] })
  frame()
  const began = performance.now()
  // The reply is drawn 10 ms into the frame; the next step is stamped with the frame's start.
  vi.mocked(performance.now).mockImplementation(() => began + 26)
  render({ status: 'idle', items: [USER, { kind: 'text', text: LONG_REPLY }] })
  frame()
  expect(replyText()).toBe('')
  vi.restoreAllMocks()
})

test('a reply already streaming when the chat opens shows what has arrived at once', () => {
  driveFrames()
  render({ status: 'running', items: [USER], draft: LONG_REPLY })
  expect(replyText()).toBe(LONG_REPLY)
  vi.restoreAllMocks()
})

test('a running turn says Working… and how long, at the foot of the feed, under the message', () => {
  render({ status: 'running', items: [USER] })
  const row = working()
  expect(row).not.toBeNull()
  expect(row!.textContent).toMatch(/^Working…\d+s$/)
  expect(row!.querySelector('[data-working-time]')!.className).toContain('tabular-nums')
  const bubble = [...container.querySelectorAll('div')].find((d) => d.textContent === 'Hi' && !d.children.length)!
  expect(bubble.compareDocumentPosition(row!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(row!.parentElement!.lastElementChild).toBe(row)
})

test('the Working… row stays put for the whole turn: the same element while text streams, steps run and text comes back', () => {
  // It used to be dots that went as text began and came back between steps, so the reply's foot jumped each time.
  render({ status: 'running', items: [USER] })
  const row = working()!
  render({ status: 'running', items: [USER], draft: 'Hel' })
  expect(working()).toBe(row)
  render({ status: 'running', items: [USER, { kind: 'text', text: 'Hello' }, tool('done', 'a.txt')] })
  expect(working()).toBe(row)
  render({ status: 'running', items: [USER, { kind: 'text', text: 'Hello' }, tool('running')] })
  expect(working()).toBe(row)
  render({ status: 'running', items: [USER, { kind: 'text', text: 'Hello' }, tool('done', 'a.txt')], draft: 'And' })
  expect(working()).toBe(row)
  expect(row.parentElement!.lastElementChild).toBe(row)
})

test('the Working… row goes when the turn ends, and says Stopping… while it stops', () => {
  render({ status: 'stopping', items: [USER] })
  expect(working()!.textContent).toMatch(/^Stopping…\d+s$/)
  render({ status: 'idle', items: [USER, { kind: 'text', text: 'Hello' }] })
  expect(working()).toBeNull()
})

test('the streaming caret takes no room in its line, so the word being typed never drops a line and comes back', () => {
  const css = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const caret = css.match(/\.streaming[^{]*::after\s*\{([^}]*content:\s*'▍'[^}]*)\}/)?.[1] ?? ''
  expect(caret).toMatch(/position:\s*var\(--caret-position,\s*absolute\)/)
  // Its containing block scrolls with the reply; a code block's lines never wrap, so there it stays in the flow.
  expect(css).toMatch(/\.streaming\s*\{\s*position:\s*relative;?\s*\}/)
  expect(css).toMatch(/\.streaming pre\s*\{\s*--caret-position:\s*static;?\s*\}/)
})

test('a streaming reply comes in without a rise: nothing moves its first line as it types', () => {
  render({ status: 'running', items: [USER] })
  render({ status: 'running', items: [USER], draft: 'Hello there' })
  const feed = container.querySelector('[role="feed"]')!
  for (let el = container.querySelector('.streaming'); el && el !== feed; el = el.parentElement) {
    expect((el as HTMLElement).style.transform, el.className).toBe('')
    expect((el as HTMLElement).style.opacity, el.className).toBe('')
  }
})

test('a running tool shows how long it has run in its own row, with no dots', () => {
  render({ status: 'running', items: [USER, tool('running')] })
  const row = [...container.querySelectorAll('button')].find((b) => b.textContent!.startsWith('Run'))!
  expect(row.querySelector('[data-running-time]')!.textContent).toMatch(/^Running for \d+s$/)
  expect(row.querySelector('[aria-label="running"]')).toBeNull()
  act(() => row.click())
  expect(container.textContent).not.toContain('Running…')
  // Opened with no output yet, its body still shows the dots.
  expect(container.querySelectorAll('[aria-label="running"]')).toHaveLength(1)
})

const list = () => container.querySelector<HTMLElement>('main .overflow-y-auto')!
const bottom = () => page.scrollHeight - VIEW_PX
const jumpButton = () => container.querySelector<HTMLButtonElement>('[aria-label="Scroll to bottom"]')
const grow = async (px: number) => {
  page.scrollHeight += px
  await layoutChanged()
}
const scrollTo = (top: number) =>
  act(() => {
    list().scrollTop = top
    list().dispatchEvent(new Event('scroll'))
  })

function type(text: string, keys: KeyboardEventInit = {}) {
  const area = container.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text)
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => {
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...keys }))
  })
}

const REPLY: Item = { kind: 'text', text: 'Hello' }

test('a chat opens scrolled to the bottom', async () => {
  render({ items: [USER, REPLY] })
  await layoutChanged()
  expect(list().scrollTop).toBe(bottom())
})

test('streamed output keeps the view at the bottom while the user is there', async () => {
  render({ status: 'running', items: [USER, REPLY], draft: 'More' })
  await layoutChanged()
  page.scrollHeight += 800
  render({ status: 'running', items: [USER, REPLY], draft: 'More and more' })
  await layoutChanged()
  expect(list().scrollTop).toBe(bottom())
  await grow(300)
  expect(list().scrollTop).toBe(bottom())
  // Scrolling back down to within FOLLOW_PX of the bottom picks the stream up again.
  scrollTo(bottom() - 200)
  scrollTo(bottom() - FOLLOW_PX)
  await grow(300)
  expect(list().scrollTop).toBe(bottom())
})

test('streamed output never drags the view once the user scrolls up', async () => {
  render({ status: 'running', items: [USER, REPLY], draft: 'More' })
  await layoutChanged()
  scrollTo(bottom() - FOLLOW_PX - 1)
  const top = list().scrollTop
  page.scrollHeight += 800
  render({ status: 'running', items: [USER, REPLY], draft: 'More and more' })
  await layoutChanged()
  render({ status: 'running', items: [USER, REPLY, { kind: 'text', text: 'More and more' }, tool('running')] })
  await layoutChanged()
  await grow(300)
  expect(list().scrollTop).toBe(top)
  expect(jumpButton()).not.toBeNull()
  scrollTo(bottom())
  await grow(300)
  expect(list().scrollTop).toBe(bottom())
})

test('a down button shows once more than the threshold of output is below the view', async () => {
  render({ status: 'running', items: [USER, REPLY], draft: 'More' })
  await layoutChanged()
  scrollTo(bottom() - FOLLOW_PX - 1)
  await grow(JUMP_BELOW_PX - FOLLOW_PX - 1)
  expect(jumpButton()).toBeNull()
  await grow(1)
  expect(jumpButton()).not.toBeNull()
  scrollTo(bottom() - JUMP_BELOW_PX)
  await vi.waitFor(() => expect(jumpButton()).toBeNull())
})

test("the down button never sits on text: while it shows, the transcript fades out under its lane", async () => {
  render({ status: 'running', items: [USER, REPLY], draft: 'More' })
  await layoutChanged()
  expect(list().hasAttribute('data-jump-lane')).toBe(false)
  scrollTo(bottom() - FOLLOW_PX - 1)
  await grow(JUMP_BELOW_PX)
  expect(jumpButton()).not.toBeNull()
  expect(list().hasAttribute('data-jump-lane')).toBe(true)
  // The lane is the button and its clearance above the box, the same room toasts keep for it.
  expect(list().style.getPropertyValue('--jump-lane')).toBe(`${JUMP_LANE_PX}px`)
  const css = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = css.match(/\[data-transcript-scroller\]\[data-jump-lane\]\s*\{([^}]*)\}/)?.[1] ?? ''
  expect(rule).toMatch(/--jump-mask:\s*linear-gradient\(to top, transparent var\(--jump-fade\)/)
  expect(rule).toMatch(/mask-image:\s*var\(--jump-mask\)/)
  expect(rule).toMatch(/scroll-padding-bottom:\s*calc\(var\(--jump-lane\)/)
  scrollTo(bottom())
  await vi.waitFor(() => expect(jumpButton()).toBeNull())
  expect(list().hasAttribute('data-jump-lane')).toBe(false)
})

test('the down button turns amber while a permission request waits below', async () => {
  render({ status: 'running', items: [USER, REPLY], draft: 'More' })
  await layoutChanged()
  scrollTo(0)
  await grow(JUMP_BELOW_PX * 3)
  expect(jumpButton()!.className).not.toContain('text-amber')
  render({ status: 'waiting', items: [USER, REPLY] })
  await layoutChanged()
  const asking = container.querySelector<HTMLButtonElement>('[aria-label="Scroll to the approval"]')!
  expect(asking.className).toContain('text-amber')
})

test('the down button glides to the bottom, hides there and follows output again', async () => {
  render({ status: 'running', items: [USER, REPLY], draft: 'More' })
  await layoutChanged()
  scrollTo(0)
  await grow(JUMP_BELOW_PX * 3)
  act(() => jumpButton()!.click())
  // A second click on its way changes nothing.
  act(() => jumpButton()?.click())
  const seen: number[] = []
  await vi.waitFor(
    () => {
      seen.push(list().scrollTop)
      expect(list().scrollTop).toBe(bottom())
    },
    { timeout: 2000, interval: 10 },
  )
  // It went through the places between, not straight there, and never back up.
  expect(seen.some((top) => top > 0 && top < bottom())).toBe(true)
  expect(seen.every((top, i) => i === 0 || top >= seen[i - 1]!)).toBe(true)
  expect(list().scrollTo).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(jumpButton()).toBeNull())
  page.scrollHeight += 800
  render({ status: 'running', items: [USER, REPLY], draft: 'More and more' })
  await layoutChanged()
  expect(list().scrollTop).toBe(bottom())
})

test('a wheel during the down button\'s glide stops it where it is, and output no longer pulls the view down', async () => {
  render({ status: 'running', items: [USER, REPLY], draft: 'More' })
  await layoutChanged()
  scrollTo(0)
  await grow(JUMP_BELOW_PX * 3)
  act(() => jumpButton()!.click())
  await vi.waitFor(() => expect(list().scrollTop).toBeGreaterThan(0), { interval: 5 })
  act(() => list().dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -40 })))
  const at = list().scrollTop
  expect(at).toBeLessThan(bottom())
  await new Promise((done) => setTimeout(done, 600))
  expect(list().scrollTop).toBe(at)
  await grow(300)
  expect(list().scrollTop).toBe(at)
})

test('sending scrolls your message to the top once, and it stays there while the reply grows under it', async () => {
  const send = vi.fn()
  render({ items: [USER, REPLY] }, send)
  await layoutChanged()
  type('Next')
  await layoutChanged()
  expect(send).toHaveBeenCalledWith({ type: 'chat.send', chatId: 'c1', text: 'Next', draft: true })
  // Where the new message sits in the transcript's content, by layout.
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.itemKind === 'user' && this.textContent?.includes('Next') ? 1200 : 0
    },
  })
  const asked: Item[] = [USER, REPLY, { kind: 'user', text: 'Next' }]
  page.scrollHeight += 100
  render({ items: asked })
  await layoutChanged()
  // A short glide there (chat/glide.ts SEND_GLIDE), not the browser's smooth scroll.
  await vi.waitFor(() => expect(list().scrollTop).toBe(1200 - PIN_TOP_PX), { interval: 5 })
  expect(list().scrollTo).not.toHaveBeenCalled()
  scrollTo(1200 - PIN_TOP_PX)
  page.scrollHeight += 600
  render({ status: 'running', items: [...asked, { kind: 'thinking', text: 'Hmm' }], draft: 'A long reply' })
  await layoutChanged()
  await grow(300)
  expect(list().scrollTop).toBe(1200 - PIN_TOP_PX)
  // A layout read clamped the scroll to a shorter end for a moment: it's put back while the message is held.
  const tall = page.scrollHeight
  page.scrollHeight = 1100 + VIEW_PX
  scrollTo(1100)
  page.scrollHeight = tall
  await grow(10)
  expect(list().scrollTop).toBe(1200 - PIN_TOP_PX)
  expect(jumpButton()).not.toBeNull()
  // Scrolling yourself lets go; at the bottom the view follows again.
  act(() => list().dispatchEvent(new Event('wheel', { bubbles: true })))
  scrollTo(bottom())
  await grow(300)
  expect(list().scrollTop).toBe(bottom())
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetTop
})

test('a message sent while a turn runs (steered or queued) scrolls to the bottom and follows', async () => {
  render({ status: 'running', items: [USER, REPLY], draft: 'More' })
  await layoutChanged()
  scrollTo(0)
  type('Also check the totals')
  await layoutChanged()
  expect(list().scrollTop).toBe(bottom())
  page.scrollHeight += 400
  render({ status: 'running', items: [USER, REPLY], draft: 'More and more' })
  await layoutChanged()
  expect(list().scrollTop).toBe(bottom())
})

test('the room under a sent message fills the view below it, and is gone once the reply fills it', async () => {
  expect(roomBelow(800, 100)).toBe(800 - PIN_TOP_PX - 100)
  expect(roomBelow(800, 800)).toBe(0)
})

test('queueing a message during a turn scrolls to the bottom and follows from there', async () => {
  render({ status: 'running', items: [USER, REPLY], draft: 'More' })
  await layoutChanged()
  scrollTo(0)
  type('Later')
  await layoutChanged()
  expect(list().scrollTop).toBe(bottom())
  page.scrollHeight += 300
  render({ status: 'running', items: [USER, REPLY, tool('running')] })
  await layoutChanged()
  expect(list().scrollTop).toBe(bottom())
})

test('the header warns while a chat may edit anywhere, and where nothing is sandboxed', () => {
  const header = () => container.querySelector('header')!.textContent
  render({})
  expect(header()).not.toMatch(/Edits anywhere|Not sandboxed/)
  render({ editAnywhere: true })
  expect(header()).toContain('Edits anywhere')
  render({}, () => {}, { workFolder: { editAnywhere: true } })
  expect(header()).toContain('Edits anywhere')
  render({}, () => {}, { workFolder: { canSandbox: false } })
  expect(header()).toContain('Not sandboxed')
  expect(header()).not.toContain('Edits anywhere')
  // Allow all is said once, by the message box's shield (amber-filled), not again in the header.
  render({ allowAll: true })
  expect(header()).not.toContain('Allow all')
  expect(container.querySelector('[data-composer] [data-permission-chip]')!.getAttribute('data-permission-chip')).toBe('allow-all')
  expect(header()).not.toContain('Edits anywhere')
  render({ allowAll: false }, () => {}, { workFolder: { allowAll: true } })
  expect(header()).not.toContain('Allow all')
})

test('the message box’s chip shows the chat’s profile; the sidebar has no picker and no switch per permission', () => {
  localStorage.setItem('kothar.panelTab', 'general')
  const chip = () => container.querySelector<HTMLButtonElement>('[data-permission-chip]')!
  const switches = () => PERMISSION_SWITCHES.filter((name) => container.querySelector(`aside button[aria-label="${PERMISSIONS[name].label}"]`))
  render({}, () => {}, { contextOpen: true })
  expect(chip().getAttribute('aria-label')).toBe('Permissions: Custom')
  expect(container.querySelector('aside button[aria-label="Permission profile"]')).toBeNull()
  expect(switches()).toEqual([])
  expect(container.querySelector('aside [role="group"][aria-label="Allowed SSH hosts"]')).toBeNull()
  render({ allowAll: true, autoNetworkCommands: true }, () => {}, { contextOpen: true })
  expect(chip().getAttribute('aria-label')).toBe('Permissions: Allow all')
  localStorage.clear()
})



const hintOf = async (element: Element) => {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return document.querySelector('[role="tooltip"]')?.textContent
}

const rowButtons = () => [...list().querySelectorAll<HTMLButtonElement>('button[aria-expanded]')]
const foldButton = () => rowButtons().find((b) => b.querySelector('[data-step-summary]'))
const before = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

test('a turn folds its steps, while running too, into one row above the reply, which opens and closes in place', async () => {
  const steps: Item[] = [tool('done', 'a.txt'), { kind: 'thinking', text: 'Installing them.' }, tool('done', '', { toolId: 't2' })]
  const items: Item[] = [USER, ...steps, { kind: 'text', text: 'All set' }]
  render({ status: 'running', items })
  expect(foldButton()?.textContent).toBe('Ran 2 commands')

  render({ status: 'idle', items })
  const fold = foldButton()!
  expect(fold.textContent).toBe('Ran 2 commands')
  expect(container.textContent).not.toContain('Installing them.')
  expect(rowButtons()).toEqual([fold])
  const reply = [...container.querySelectorAll('p')].find((p) => p.textContent === 'All set')!
  expect(before(fold, reply)).toBe(true)

  act(() => fold.click())
  expect(fold.getAttribute('aria-expanded')).toBe('true')
  expect(container.textContent).toContain('Thought')
  const chevronTurned = (b: Element) => !!b.firstElementChild!.closest('.group[data-open]')
  expect(rowButtons().map(chevronTurned)).toEqual([true, false, false, false])
  act(() => fold.click())
  await vi.waitFor(() => expect(container.textContent).not.toContain('Thought'))
})

test('a turn that ended without a reply keeps its last line below the fold, and one step never folds', () => {
  const looked: Item[] = [tool('done'), tool('done', 'b.txt', { toolId: 't3' }), tool('stopped', '', { toolId: 't2' })]
  render({ items: [USER, ...looked, { kind: 'error', text: 'Interrupted' }] })
  expect(foldButton()?.textContent).toBe('Ran 3 commands')
  expect(container.textContent).toContain('Interrupted')
  render({ items: [USER, tool('done'), { kind: 'text', text: 'Done' }] })
  expect(foldButton()).toBeUndefined()
  expect(rowButtons().map((b) => b.textContent)).toEqual([expect.stringContaining('Ran')])
})

test('thinking and tool calls show unfolded by default from Settings, the one place that chooses it, for every chat', () => {
  Element.prototype.scrollIntoView = vi.fn()
  localStorage.clear()
  reloadSteps()
  const steps: Item[] = [{ kind: 'thinking', text: 'Pondering' }, tool('done', 'a.txt'), { kind: 'text', text: 'Hm.' }]
  const items: Item[] = [USER, ...steps, { kind: 'text', text: 'All set' }]
  const open = () => rowButtons().map((b) => b.getAttribute('aria-expanded'))
  render({ items }, () => {}, { contextOpen: true })
  // "Hm." is text, so it stays a reply outside the fold.
  expect(foldButton()?.textContent).toBe('Ran 1 command')
  expect(container.textContent).toContain('Hm.')

  act(() => showStepsByDefault(true))
  expect(foldButton()).toBeUndefined()
  expect(open()).toEqual(['true', 'true'])
  expect(container.textContent).toContain('Pondering')
  act(() => rowButtons()[1]!.click())
  expect(open()).toEqual(['true', 'false'])

  // No per-chat choice in the sidebar: Settings → Appearance is the one place.
  expect(container.querySelector('aside button[aria-label="Thinking and tool calls"]')).toBeNull()
  render({ id: 'c2', items }, () => {}, { contextOpen: true })
  expect(foldButton()).toBeUndefined()
  act(() => showStepsByDefault(false))
  expect(foldButton()?.textContent).toBe('Ran 1 command')
  localStorage.clear()
  reloadSteps()
})

test('a waiting approval shows once: its step’s row waits for the answer, unless it carries the change it asks to make', () => {
  const asked = { requestId: 'r1', name: 'Edit', toolKind: 'edit' as const, summary: 'a.ts', path: 'a.ts', input: {}, outcome: 'pending' as const }
  const step = (more: object = {}): Item => tool('waiting', '', { summary: 'a.ts', toolKind: 'edit', permission: asked, ...more })
  const card = () => container.querySelector('[data-request]')
  render({ status: 'waiting', items: [USER, step()] })
  expect(card()).not.toBeNull()
  expect(rowButtons()).toHaveLength(0)
  expect(container.textContent).not.toContain('Waiting for approval')
  render({ status: 'waiting', items: [USER, step({ diffs: [{ path: 'a.ts', hunks: [{ newStart: 1, lines: ['+x'] }], added: 1, removed: 0 }] })] })
  expect(card()).not.toBeNull()
  expect(rowButtons()).toHaveLength(1)
  // Left unanswered as the turn ended: the row is back, with no card.
  render({ status: 'idle', items: [USER, step({ state: 'stopped', permission: { ...asked, outcome: 'cancelled' } })] })
  expect(card()).toBeNull()
  expect(rowButtons()).toHaveLength(1)
})

test("a permission is its card while pending, then its tool's row with a verdict badge", async () => {
  const asked = { requestId: 'r1', name: 'Bash', summary: 'ls', input: { command: 'ls' } }
  type Outcome = 'pending' | 'allowed' | 'denied'
  const withVerdict = (toolId: string, outcome: Outcome, auto?: true, toolKind: ToolKind = 'shell'): Item =>
    tool(outcome === 'pending' ? 'waiting' : 'done', '', {
      toolId,
      permission: { ...asked, toolKind, requestId: `r-${toolId}`, outcome, ...(auto && { auto }) },
    })
  const sent: ClientMessage[] = []
  render({ status: 'waiting', items: [USER, withVerdict('t1', 'pending')] }, (m) => sent.push(m))
  expect(rowButtons()).toHaveLength(0)
  const approve = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Approve')!
  act(() => approve.click())
  expect(sent.at(-1)).toEqual({ type: 'permission.respond', chatId: 'c1', requestId: 'r-t1', allow: true })

  const verdicts = [
    withVerdict('t1', 'allowed'),
    withVerdict('t2', 'allowed', true),
    withVerdict('t3', 'denied', true, 'edit'),
  ]
  act(() => showStepsByDefault(true))
  render({ status: 'running', items: [USER, ...verdicts, withVerdict('t4', 'denied')] })
  const rows = rowButtons()
  expect(rows).toHaveLength(4)
  const badges = rows.map((b) => b.querySelector('[data-verdict]')?.textContent)
  expect(badges).toEqual(['Approved', 'Allowed automatically', 'Blocked', 'Denied'])
  // In a narrow row the pill's second word gives way, so the command keeps its room.
  expect(rows[1]!.className).toContain('@container/step')
  expect(rows[1]!.querySelector('[data-verdict] span')!.className).toContain('@max-[480px]/step:hidden')
  expect([...container.querySelectorAll('button')].some((b) => b.textContent === 'Approve')).toBe(false)
  expect(await hintOf(rows[2]!.querySelector('[data-verdict]')!)).toContain('Outside the folders agents may change here')
  act(() => showStepsByDefault(false))
  localStorage.clear()
  reloadSteps()
})

test('says why Kothar allowed a command or an edit without asking', async () => {
  const allowed = (toolKind: 'shell' | 'edit'): Item =>
    tool('done', '', {
      permission: { requestId: 'r1', name: 'X', toolKind, summary: 'x', input: {}, outcome: 'allowed', auto: true },
    })
  const badge = () => container.querySelector('[data-verdict]')!
  render({ items: [USER, allowed('shell')] })
  expect(await hintOf(badge())).toMatch(/lets commands like this run without asking/)
  act(() => root.render(<></>))
  render({ items: [USER, allowed('edit')] })
  expect(await hintOf(badge())).toContain('lets agents edit here without asking')
})

test('a permission without a tool row keeps a row of its own, with the same badge', () => {
  const permission: Item = {
    kind: 'permission',
    requestId: 'r1',
    name: 'Write',
    toolKind: 'edit',
    summary: '/x.ts',
    input: {},
    outcome: 'denied',
  }
  render({ status: 'running', items: [USER, permission] })
  const [row] = rowButtons()
  // What it asked to do, never that it did.
  expect(row!.textContent).toContain('Edit/x.ts')
  expect(row!.querySelector('[data-verdict]')?.textContent).toBe('Denied')
})

test('messages, replies, their code, tool output and permission input each copy their own text', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  const reply = 'Ran **it**:\n\n```sh\nls -a\n```'
  const input = { path: '/x.ts' }
  const items: Item[] = [
    { kind: 'user', text: 'Copy *me*' },
    tool('done', 'a.txt'),
    { kind: 'permission', requestId: 'r1', name: 'Write', toolKind: 'edit', summary: '/x.ts', input, outcome: 'denied' },
    { kind: 'text', text: reply },
    tool('done', '', { toolId: 't2' }),
  ]
  // Idle, so the reply has its Copy (a running reply has none yet): its steps fold, so open them, then each step.
  render({ items })
  for (let i = 0; i < 2; i++) act(() => rowButtons().forEach((b) => b.getAttribute('aria-expanded') === 'false' && b.click()))
  const copies: [string | null, string][] = []
  for (const button of list().querySelectorAll<HTMLButtonElement>('button[aria-label^="Copy"]')) {
    const label = button.getAttribute('aria-label')
    await act(async () => button.click())
    copies.push([label, writeText.mock.lastCall![0]])
  }
  expect(copies).toEqual([
    ['Copy message', 'Copy *me*'],
    ['Copy output', 'a.txt'],
    ['Copy input', JSON.stringify(input, null, 2)],
    ['Copy code', 'ls -a'],
    ['Copy reply', reply],
  ])
})

describe("a reply's Copy and ⋯ show while any row of that reply is hovered", () => {
  const turns: Item[] = [
    { kind: 'user', text: 'Go', entry: 0 },
    { kind: 'text', text: 'First I look.', entry: 1 },
    tool('done', 'a.txt'),
    { kind: 'text', text: 'Then I fix it.', entry: 3 },
    { kind: 'user', text: 'Next', entry: 4 },
    { kind: 'text', text: 'Second answer.', entry: 5 },
    { kind: 'report', chatId: 'w1', name: 'Look', text: 'done', entry: 6 },
    { kind: 'text', text: 'After the report.', entry: 7 },
  ]
  const row = (entry: number) => list().querySelector<HTMLElement>(`[data-item-kind][data-entry="${entry}"]`)!
  const bars = () => [...list().querySelectorAll<HTMLElement>('[data-reply-bar]')]
  const shown = () => bars().map((bar) => bar.hasAttribute('data-turn-hover'))
  const over = (target: Element, from: Element | null = null) =>
    act(() => void target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: from })))
  const out = (target: Element, to: Element | null) =>
    act(() => void target.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: to })))
  afterEach(() => {
    // The mark is one for the window: leave none behind for the next test.
    const feed = container.querySelector('[role="feed"]')
    if (feed) out(feed, null)
  })

  test('no general-sibling rule drives it: each :hover change made the browser restyle every later row', () => {
    const css = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).not.toMatch(/:hover[^{},]*~/)
    expect(css).toMatch(/\[data-item-kind\]:hover \.reply-bar > \*,\s*\.reply-bar\[data-turn-hover\] > \* \{\s*opacity: 1;\s*\}/)
  })

  test('from any earlier row of the reply; never past a message or a report', () => {
    render({ items: turns })
    expect(bars()).toHaveLength(3)
    expect(shown()).toEqual([false, false, false])
    over(row(1).querySelector('.markdown')!)
    expect(shown()).toEqual([true, false, false])
    over(row(5))
    expect(shown()).toEqual([false, true, false])
    // A message or report starts the next turn: hovering it shows no reply's row.
    over(row(4))
    expect(shown()).toEqual([false, false, false])
    over(row(6))
    expect(shown()).toEqual([false, false, false])
    // The row that holds the bar: CSS's :hover shows it, and the mark is on too, so moving within the reply writes nothing.
    over(row(7))
    expect(shown()).toEqual([false, false, true])
  })

  test('one write per change of reply; none while the pointer moves within the same reply', () => {
    render({ items: turns })
    over(row(1))
    const marks: MutationRecord[] = []
    const watch = new MutationObserver((records) => marks.push(...records))
    watch.observe(list(), { subtree: true, attributes: true, attributeFilter: ['data-turn-hover'] })
    const settle = () => marks.push(...watch.takeRecords())
    over(row(1).querySelector('.markdown')!)
    over(list().querySelector('[data-item-kind="steps"],[data-item-kind="tool"]') ?? row(3))
    over(row(3))
    settle()
    expect(marks).toHaveLength(0)
    over(row(5))
    settle()
    expect(marks).toHaveLength(2) // the old bar's mark off, the new one's on
    watch.disconnect()
  })

  test('never stays on: leaving the transcript, the scroll shield taking the pointer, or the feed between rows', () => {
    render({ items: turns })
    const feed = container.querySelector('[role="feed"]')!
    over(row(1))
    out(row(1), null) // out of the window
    expect(shown()).toEqual([false, false, false])
    over(row(1))
    out(row(1), container.querySelector('[data-hover-shield]'))
    expect(shown()).toEqual([false, false, false])
    over(row(1))
    over(feed) // the gap between rows
    expect(shown()).toEqual([false, false, false])
    // Out of one row onto another of the same reply keeps it; the mouseover that follows decides.
    over(row(1))
    out(row(1), row(3))
    expect(shown()).toEqual([true, false, false])
  })

  test('a turn that ends under a still pointer shows its row at once', () => {
    render({ status: 'running', items: turns.slice(0, 4) })
    expect(bars()).toHaveLength(0)
    over(row(1))
    render({ status: 'idle', items: turns.slice(0, 4) })
    expect(shown()).toEqual([true])
  })

  test('keyboard focus and an open menu still show it without the pointer (COPY_REVEAL, MoreMenu)', () => {
    render({ items: turns })
    const [copy, more] = [...bars()[0]!.querySelectorAll('button')]
    expect(copy!.className).toMatch(/focus-visible:opacity-100/)
    expect(more!.className).toMatch(/focus-visible:opacity-100/)
    expect(more!.className).toMatch(/data-\[state=open\]:opacity-100/)
    expect(copy!.className).toMatch(/\[@media\(hover:none\)\]:opacity-100/)
  })
})

describe('one Copy and ⋯ row per reply', () => {
  const pieces: Item[] = [
    { kind: 'user', text: 'Go', entry: 0 },
    { kind: 'text', text: 'First I look.', entry: 1 },
    tool('done', 'a.txt'),
    { kind: 'text', text: 'Then I *fix* it.\n\n```sh\nls\n```', entry: 3 },
  ]
  const copies = () => list().querySelectorAll<HTMLButtonElement>('button[aria-label="Copy reply"]')
  const menus = () => list().querySelectorAll('button[aria-label="More for this reply"]')

  test("a message's Copy lights with the same fill as the ⋯ beside it (reply action hovers)", () => {
    render({ items: pieces })
    const more = list().querySelector<HTMLButtonElement>('button[aria-label="More for this reply"]')!
    expect(more.className).toMatch(/hover:bg-raised/)
    for (const label of ['Copy reply', 'Copy message']) {
      expect(list().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.className).toMatch(/hover:bg-raised!/)
    }
    // A code block's Copy floats on a lifted chip, where the ink wash still shows on any theme.
    expect(list().querySelector<HTMLButtonElement>('button[aria-label="Copy code"]')!.className).not.toMatch(/bg-raised/)
  })

  test('a reply with text, a tool call and more text draws one row, under its last text', () => {
    render({ items: pieces })
    expect(copies()).toHaveLength(1)
    expect(menus()).toHaveLength(1)
    expect(copies()[0]!.closest('[data-entry]')?.getAttribute('data-entry')).toBe('3')
    // The code block keeps its own Copy.
    expect(list().querySelectorAll('button[aria-label="Copy code"]')).toHaveLength(1)
  })

  test("Copy takes the whole reply's text, in order, without the tool call's output", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render({ items: pieces })
    await act(async () => copies()[0]!.click())
    expect(writeText).toHaveBeenCalledWith('First I look.\n\nThen I *fix* it.\n\n```sh\nls\n```')
  })

  test('a reply still running has no row; it gets one when it ends', () => {
    render({ status: 'running', items: pieces })
    expect(copies()).toHaveLength(0)
    expect(menus()).toHaveLength(0)
    render({ status: 'idle', items: pieces })
    expect(copies()).toHaveLength(1)
  })

  test('a reply that ends in an error or Interrupted draws its row after it, floating at the foot of the reply (S-A1)', () => {
    const interrupted: Item = { kind: 'error', text: 'Interrupted', errorKind: 'interrupted', entry: 4 }
    render({ items: [...pieces, interrupted] })
    const copy = copies()[0]!
    const word = [...list().querySelectorAll('div')].findLast((d) => d.textContent === 'Interrupted')!
    expect(before(word, copy)).toBe(true)
    // Over the room every reply's end keeps, rather than a line of its own under the text.
    const bar = copy.closest<HTMLElement>('[data-reply-bar]')!
    expect(bar.className).toMatch(/\babsolute\b/)
    expect(bar.closest('[data-reply-end]')!.contains(word)).toBe(true)
    // Inside the reply end's own box, at its foot: a row that skips drawing off screen (content-visibility) clips what
    // hangs outside it, so a row below the box would be neither seen nor clickable.
    expect(bar.className).toMatch(/\bbottom-0\b/)
    expect(bar.className).not.toMatch(/top-full/)
    expect(list().querySelector('[data-entry="3"] button[aria-label="Copy reply"]')).toBeNull()
  })

  test('every finished reply ends its turn with the same room under it, one with no words too, but only one with words gets a row', () => {
    const failed: Item[] = [{ kind: 'user', text: 'Again', entry: 4 }, { kind: 'error', text: 'Interrupted', errorKind: 'interrupted', entry: 5 }]
    render({ items: [...pieces, ...failed, { kind: 'user', text: 'Once more', entry: 6 }] })
    const ends = [...list().querySelectorAll('[data-reply-end]')]
    expect(ends).toHaveLength(2)
    expect(ends.every((end) => end.classList.contains('pb-(--reply-end-room)'))).toBe(true)
    expect(ends.map((end) => !!end.querySelector('[data-reply-bar]'))).toEqual([true, false])
  })

  test('a retry that starts its reply over draws the repeated words once, and Copy takes them once (N-A7)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const retried: Item[] = [
      { kind: 'user', text: 'Go', entry: 0 },
      { kind: 'text', text: 'Starting.', entry: 1 },
      { kind: 'error', text: 'fetch failed', errorKind: 'network', entry: 2 },
      { kind: 'note', text: 'The connection dropped', entry: 3 },
      { kind: 'text', text: 'Starting.', entry: 4 },
      { kind: 'text', text: 'Done.', entry: 5 },
    ]
    render({ items: retried })
    const said = [...list().querySelectorAll('.markdown')].map((m) => m.textContent)
    expect(said).toEqual(['Starting.', 'Done.'])
    expect(list().querySelector('[data-entry="4"] [data-repeat]')).not.toBeNull()
    await act(async () => copies()[0]!.click())
    expect(writeText).toHaveBeenCalledWith('Starting.\n\nDone.')
  })

  test("the reply's Copy says Copied below itself, never over the reply's words (N-A6)", async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true })
    render({ items: pieces })
    await act(async () => copies()[0]!.click())
    await vi.waitFor(() => expect(document.querySelector('[data-side]')?.getAttribute('data-side')).toBe('bottom'))
  })

  test('each reply between messages gets its own row, and a new text moves the row down', () => {
    const two: Item[] = [...pieces, { kind: 'user', text: 'Again', entry: 4 }, { kind: 'text', text: 'Sure.', entry: 5 }]
    render({ items: two })
    expect([...copies()].map((b) => b.closest('[data-entry]')?.getAttribute('data-entry'))).toEqual(['3', '5'])
    render({ items: [...two, tool('done', 'b.txt', { toolId: 't9' }), { kind: 'text', text: 'Done.', entry: 7 }] })
    expect([...copies()].map((b) => b.closest('[data-entry]')?.getAttribute('data-entry'))).toEqual(['3', '7'])
  })
})

const FORMAT = 'How should I format the output?'
const SECTIONS = 'Which sections should I include?'
const QUESTIONS = [
  {
    header: 'Format',
    question: FORMAT,
    options: [
      { label: 'Summary', description: 'Brief overview' },
      { label: 'Detailed', description: 'Full explanation' },
    ],
    multiSelect: false,
  },
  {
    header: 'Sections',
    question: SECTIONS,
    options: [
      { label: 'Introduction', description: 'Opening context' },
      { label: 'Body', description: 'The main part' },
      { label: 'Conclusion', description: 'Final summary' },
    ],
    multiSelect: true,
  },
]
type QuestionItem = Extract<Item, { kind: 'question' }>
const question = (change: Partial<QuestionItem> = {}): Item => ({
  kind: 'question',
  requestId: 'q1',
  questions: QUESTIONS,
  outcome: 'pending',
  ...change,
})
const card = () => container.querySelector<HTMLElement>('[data-question]')
const press = (key: string, target: Element = document.body) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
const choices = () => [...card()!.querySelectorAll<HTMLButtonElement>('[role="radio"], [role="checkbox"]')]
const checked = () => choices().flatMap((c) => (c.getAttribute('aria-checked') === 'true' ? [c.dataset.label] : []))
const buttonNamed = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === name)!

test('a pending question is a card: a tab per question, option rows, number keys, an Other field, Enter submits', () => {
  const sent: ClientMessage[] = []
  render({ status: 'waiting', items: [USER, question()] }, (m) => sent.push(m))
  const tabs = [...card()!.querySelectorAll('[role="tab"]')]
  expect(tabs.map((t) => t.textContent)).toEqual(['Format', 'Sections'])
  expect(card()!.textContent).toContain(FORMAT)
  // A word longer than the card, such as a tool's name, breaks rather than running off a phone's screen.
  expect(card()!.className).toMatch(/\bwrap-break-word\b/)
  expect(choices().map((c) => c.getAttribute('role'))).toEqual(['radio', 'radio', 'radio'])
  const [summary] = choices()
  expect(summary!.querySelector('strong')?.textContent).toBe('Summary')
  expect(summary!.textContent).toContain('Brief overview')
  expect(choices().at(-1)!.textContent).toContain('Other…')

  press('2')
  expect(card()!.textContent).toContain(SECTIONS)
  expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
  expect(choices().map((c) => c.getAttribute('role'))).toEqual(Array(4).fill('checkbox'))
  press('1')
  press('3')
  press('2')
  press('2')
  expect(checked()).toEqual(['Introduction', 'Conclusion'])
  press('4')
  const other = card()!.querySelector<HTMLInputElement>('input[aria-label="Other answer"]')!
  expect(document.activeElement).toBe(other)
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(other, 'Appendix')
    other.dispatchEvent(new Event('input', { bubbles: true }))
  })
  press('1', other)
  expect(checked()).toEqual(['Introduction', 'Conclusion', 'Other'])
  press('Enter', other)
  expect(sent.filter((m) => m.type === 'question.respond')).toEqual([
    {
      type: 'question.respond',
      chatId: 'c1',
      requestId: 'q1',
      answers: { [FORMAT]: ['Detailed'], [SECTIONS]: ['Introduction', 'Conclusion', 'Appendix'] },
    },
  ])
})

test('before the last question the main button is Next, then Back returns and Submit shows on the last', () => {
  const sent: ClientMessage[] = []
  render({ status: 'waiting', items: [USER, question()] }, (m) => sent.push(m))
  const tab = (name: string) =>
    [...card()!.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) => t.textContent?.includes(name))!
  expect(buttonNamed('Submit')).toBeUndefined()
  expect(buttonNamed('Back')).toBeUndefined()
  expect(buttonNamed('Next').disabled).toBe(true)
  press('Enter')
  expect(tab('Format').getAttribute('aria-selected')).toBe('true')

  // A multi-select question never moves on by itself, so Next does.
  act(() => tab('Sections').click())
  act(() => choices()[1]!.click())
  act(() => buttonNamed('Back').click())
  expect(tab('Format').getAttribute('aria-selected')).toBe('true')
  expect(buttonNamed('Next')).toBeDefined()
  press('1')
  expect(tab('Sections').getAttribute('aria-selected')).toBe('true')
  press('ArrowLeft')
  expect(buttonNamed('Next').disabled).toBe(false)
  act(() => buttonNamed('Next').click())
  expect(tab('Sections').getAttribute('aria-selected')).toBe('true')
  expect(buttonNamed('Next')).toBeUndefined()
  press('ArrowLeft')
  press('Enter')
  expect(tab('Sections').getAttribute('aria-selected')).toBe('true')
  expect(sent.filter((m) => m.type === 'question.respond')).toEqual([])
  act(() => buttonNamed('Submit').click())
  expect(sent.filter((m) => m.type === 'question.respond')).toEqual([
    { type: 'question.respond', chatId: 'c1', requestId: 'q1', answers: { [FORMAT]: ['Summary'], [SECTIONS]: ['Body'] } },
  ])
})

test('Submit with an earlier question open shows that question, and Skip declines', () => {
  const sent: ClientMessage[] = []
  render({ status: 'waiting', items: [USER, question()] }, (m) => sent.push(m))
  const tabs = () => [...card()!.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const tab = (name: string) => tabs().find((t) => t.textContent?.includes(name))!
  act(() => tab('Sections').click())
  act(() => choices()[1]!.click())
  expect(buttonNamed('Submit').disabled).toBe(false)
  act(() => buttonNamed('Submit').click())
  expect(sent.filter((m) => m.type === 'question.respond')).toEqual([])
  expect(tab('Format').getAttribute('aria-selected')).toBe('true')
  act(() => tab('Sections').click())
  press('Enter')
  expect(tab('Format').getAttribute('aria-selected')).toBe('true')
  act(() => choices()[0]!.click())
  act(() => buttonNamed('Submit').click())
  press('Enter')
  expect(sent.filter((m) => m.type === 'question.respond')).toEqual([
    { type: 'question.respond', chatId: 'c1', requestId: 'q1', answers: { [FORMAT]: ['Summary'], [SECTIONS]: ['Body'] } },
  ])
  expect(buttonNamed('Skip').disabled).toBe(true)

  render({ status: 'waiting', items: [USER, question({ requestId: 'q2' })] }, (m) => sent.push(m))
  act(() => buttonNamed('Skip').click())
  expect(sent.at(-1)).toEqual({ type: 'question.respond', chatId: 'c1', requestId: 'q2' })
})

test('one question shows no tabs, and keys typed elsewhere never pick an option', () => {
  render({ status: 'waiting', items: [USER, question({ questions: QUESTIONS.slice(0, 1) })] })
  expect(card()!.querySelector('[role="tab"]')).toBeNull()
  expect(buttonNamed('Submit').disabled).toBe(true)
  expect(buttonNamed('Next')).toBeUndefined()
  expect(buttonNamed('Back')).toBeUndefined()
  const composer = container.querySelector('textarea')!
  composer.focus()
  press('1', composer)
  expect(checked()).toEqual([])
  const placeholder = composer.placeholder || composer.getAttribute('aria-placeholder')
  expect(placeholder).toBe('Waiting for your answer… Enter sends it next')
  render({ status: 'stopping', items: [USER, question({ questions: QUESTIONS.slice(0, 1) })] })
  expect(card()!.textContent).toContain('Stopping…')
  expect(choices().every((c) => c.disabled)).toBe(true)
})

test('an answered question shrinks to a row of its answers, which folds with the steps once the turn ends', () => {
  const answers = { [FORMAT]: ['Detailed'], [SECTIONS]: ['Introduction', 'Body'] }
  const items: Item[] = [USER, tool('done'), question({ outcome: 'answered', answers }), REPLY]
  render({ status: 'running', items })
  expect(card()).toBeNull()
  expect(foldButton()).toBeUndefined()
  const row = rowButtons().find((b) => b.textContent?.includes('Format'))!
  expect(row.textContent).toContain('Format → Detailed')
  expect(row.textContent).toContain('Sections → Introduction, Body')
  act(() => row.click())
  expect(container.textContent).toContain(SECTIONS)
  render({ status: 'idle', items })
  expect(foldButton()?.textContent).toBe('Ran 1 command')
  render({ status: 'running', items: [USER, question({ outcome: 'skipped' })] })
  expect(rowButtons()[0]!.querySelector('[data-verdict]')?.textContent).toBe('Skipped')
})

test('with steps folded, a question waiting for an answer keeps its turn unfolded, the card after the steps', () => {
  const steps: Item[] = [tool('done'), { kind: 'thinking', text: 'Which format?' }, tool('done', '', { toolId: 't2' })]
  render({ status: 'waiting', items: [USER, ...steps, question()] })
  expect(foldButton()).toBeUndefined()
  const [first] = rowButtons()
  expect(first!.textContent).toContain('Ran')
  expect(card()).not.toBeNull()
  expect(before(first!, card()!)).toBe(true)
  const composer = container.querySelector('textarea')!
  expect(composer.placeholder || composer.getAttribute('aria-placeholder')).toBe(
    'Waiting for your answer… Enter sends it next',
  )
})

test('the down button points at a question waiting below', async () => {
  render({ status: 'running', items: [USER, REPLY], draft: 'More' })
  await layoutChanged()
  scrollTo(0)
  await grow(JUMP_BELOW_PX * 3)
  render({ status: 'waiting', items: [USER, REPLY, question()] })
  await layoutChanged()
  const asking = container.querySelector<HTMLButtonElement>('[aria-label="Scroll to the question"]')!
  expect(asking.className).toContain('text-amber')
})



test('a subagent is view only: no composer, just a Stop button while it runs', () => {
  const sent: ClientMessage[] = []
  render({ worker: true, parentId: 'p1', status: 'running' }, (m) => sent.push(m))
  expect(container.querySelector('textarea')).toBeNull()
  const bar = container.querySelector('[aria-label="Subagent"]')!
  expect(bar.textContent).toContain('view only')
  const stop = [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Stop')!
  act(() => stop.click())
  expect(sent.at(-1)).toEqual({ type: 'chat.interrupt', chatId: 'c1' })
  render({ worker: true, parentId: 'p1', status: 'idle' })
  expect(container.querySelector('[aria-label="Subagent"] button')).toBeNull()
})

test("a subagent's bar names the model it runs on, as its engine lists it, since it has no composer to show it", () => {
  const engines: EngineInfo[] = [
    { id: 'cc', name: 'Claude Code', enabled: true, installed: true, signedIn: true, models: [{ id: 'sonnet', label: 'Sonnet' }] },
  ]
  const bar = () => container.querySelector('[aria-label="Subagent"]')!.textContent
  render({ worker: true, parentId: 'p1', engine: 'cc', run: { engine: 'cc', model: 'sonnet' } }, () => {}, { engines })
  expect(bar()).toContain(' · Sonnet · view only')
  // A model its engine doesn't list goes by its id; nothing running, no model.
  render({ worker: true, parentId: 'p1', engine: 'cc', run: { engine: 'cc', model: 'mystery-1' } }, () => {}, { engines })
  expect(bar()).toContain(' · mystery-1 · view only')
  render({ worker: true, parentId: 'p1', engine: 'cc' }, () => {}, { engines })
  expect(bar()).not.toContain('Sonnet')
})

test("in a subagent's bar the lead's name is cut first, then a long model, and view only never", () => {
  const engines: EngineInfo[] = [{ id: 'cc', name: 'Claude Code', enabled: true, installed: true, signedIn: true, models: [{ id: 'sonnet', label: 'Sonnet' }] }]
  render({ worker: true, parentId: 'p1', engine: 'cc', run: { engine: 'cc', model: 'sonnet' } }, () => {}, { engines, chats: [viewOf({ id: 'p1', name: 'Garden planner' })] })
  const parts = [...container.querySelectorAll('[aria-label="Subagent"] [data-text]')].map((e) => [e.getAttribute('data-text'), e.textContent!.trim()])
  expect(parts).toEqual([['preview', 'Subagent of Garden planner'], ['preview', '· Sonnet'], ['value', '· view only']])
  const [name, model] = container.querySelectorAll('[aria-label="Subagent"] [data-text]')
  expect(name!.className).not.toContain('shrink-0')
  expect(model!.className).toContain('shrink-0')
})

test('while busy, the empty composer shows its status as a sweeping highlight instead of a plain placeholder', () => {
  const box = () => container.querySelector('textarea')!
  const shimmer = () => container.querySelector('[data-composer] .shimmer')
  render({ status: 'idle' })
  expect(shimmer()).toBeNull()
  expect(box().placeholder).toBe('Message')
  render({ status: 'running' })
  expect(shimmer()!.textContent).toBe('Working… Enter sends it next')
  expect(box().getAttribute('placeholder')).toBeNull()
  expect(box().getAttribute('aria-placeholder')).toBe('Working… Enter sends it next')
  render({ status: 'waiting' })
  expect(shimmer()!.getAttribute('data-status')).toBe('waiting')
})


test('the right sidebar has no Context tab: with no extension panel it says so, and an old saved Context tab is ignored', () => {
  for (const old of ['context', 'permissions', 'general']) {
    localStorage.setItem('kothar.panelTab', old)
    render({}, () => {}, { contextOpen: true })
    const aside = container.querySelector('aside[aria-label="Right sidebar"]')!
    expect(aside.textContent).toContain(NO_TABS)
    expect(aside.querySelector('[data-instruction-card]')).toBeNull()
    expect(container.querySelector('aside[aria-label="Context"]')).toBeNull()
  }
  localStorage.clear()
})

test('file paths stay hidden at the top of a space and in its folders panel until Settings shows them', () => {
  const item: ContextItem = { section: 'folders', path: '/repo/app', from: 'c1', text: '' }
  const shows = (path: string) => [...container.querySelectorAll('span')].some((s) => s.textContent === path)
  render({}, () => {}, { contextOpen: true, contextItems: [item], folder: '/repo/app' })
  expect(shows('/repo/app')).toBe(false)
  // The folder button names the folder; with paths shown, its whole path.
  expect(container.querySelector('[data-space-folders-button]')!.textContent).toBe('app')
  act(() => showPaths('header', true))
  expect(container.querySelector('header')!.textContent).toContain('/repo/app')
  act(() => showPaths('header', false))
  const trigger = container.querySelector<HTMLButtonElement>('[data-space-folders-button]')!
  act(() => {
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    trigger.click()
  })
  const panel = () => document.querySelector('[data-space-folders]')!
  expect(panel().textContent).not.toContain('/repo/app')
  act(() => showPaths('context', true))
  expect(panel().textContent).toContain('/repo/app')
  act(() => {
    showPaths('header', false)
    showPaths('context', false)
  })
})

test('every chat, Home too, picks its permission profile from the chip in its message box', () => {
  Element.prototype.scrollIntoView = vi.fn()
  const chip = () => container.querySelector<HTMLButtonElement>('[data-permission-chip]')!
  for (const chat of [{}, { id: 'main', name: 'Home', extension: 'home' }]) {
    for (const profile of ['always-ask', 'read-only'] as const) {
      const sent: ClientMessage[] = []
      render(chat, (m) => sent.push(m))
      act(() => void chip().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
      act(() => document.querySelector<HTMLElement>(`[data-permission-profile="${profile}"]`)!.click())
      const chatId = 'id' in chat ? chat.id : 'c1'
      expect(sent.at(-1)).toEqual({ type: 'chat.setProfile', chatId, profile })
    }
  }
  // Settings' defaults decide what a chat with no switches of its own reads as.
  render({}, () => {}, { workFolder: Object.fromEntries(PERMISSION_SWITCHES.map((n) => [n, false])) })
  expect(chip().getAttribute('aria-label')).toBe('Permissions: Always ask')
  render({ autoRead: true, autoFetch: true }, () => {}, { workFolder: Object.fromEntries(PERMISSION_SWITCHES.map((n) => [n, false])) })
  expect(chip().getAttribute('aria-label')).toBe('Permissions: Read only')
})

test('the Context tab has no permissions summary: the message box’s shield is the one place for permissions', () => {
  localStorage.setItem('kothar.panelTab', 'context')
  render({}, () => {}, { contextOpen: true, workFolder: { editAnywhere: true } })
  expect(container.querySelector('aside section[aria-label="What agents here may do"]')).toBeNull()
  expect(container.querySelector('aside button[aria-label="Change permissions"]')).toBeNull()
  localStorage.clear()
})


const SPACE = viewOf({ id: 'p1', name: 'Space' })
const pendingTool = (outcome: 'pending' | 'allowed') =>
  tool(outcome === 'pending' ? 'waiting' : 'running', '', {
    summary: 'rm -rf build',
    permission: { requestId: 'r1', name: 'Bash', toolKind: 'shell', summary: 'rm -rf build', input: {}, outcome },
  })
const worker = (change: Partial<ChatView> = {}) =>
  viewOf({ id: 's1', name: 'Fix tests', parentId: 'p1', worker: true, status: 'waiting', items: [USER, pendingTool('pending')], ...change })

test("a subagent's permission request waits in its space, which answers it and turns the down button amber", async () => {
  const sent: ClientMessage[] = []
  const space = { ...SPACE, status: 'running' as const, items: [USER, REPLY], draft: 'More' }
  render(space, (m) => sent.push(m), { chats: [worker()] })
  await layoutChanged()
  const card = () => container.querySelector('[aria-label="Subagent requests"] [role="group"]')
  expect(card()!.textContent).toContain('Subagent Fix tests: Run')
  expect(card()!.textContent).toContain('rm -rf build')
  scrollTo(0)
  await grow(JUMP_BELOW_PX * 3)
  expect(container.querySelector('[aria-label="Scroll to the approval"]')!.className).toContain('text-amber')

  const approve = [...card()!.querySelectorAll('button')].find((b) => b.textContent === 'Approve')!
  act(() => approve.click())
  expect(sent.at(-1)).toEqual({ type: 'permission.respond', chatId: 's1', requestId: 'r1', allow: true })

  render(space, () => {}, { chats: [worker({ status: 'running', items: [USER, pendingTool('allowed')] })] })
  await layoutChanged()
  expect(card()).toBeNull()
  render(space, () => {}, { chats: [worker({ status: 'stopping' })] })
  await layoutChanged()
  expect(card()).toBeNull()
})

test("an extension's wait shows above the composer with its buttons, in the chat and in its subagent's space", () => {
  const sent: ClientMessage[] = []
  const wait = {
    extension: 'browser',
    text: 'Browser: Log in to GitHub',
    buttons: [
      { id: 'open', label: 'Open browser' },
      { id: 'done', label: 'Done', primary: true },
    ],
  }
  const bar = () => container.querySelector('[aria-label="Waiting for you"]')
  const space = { ...SPACE, status: 'waiting' as const, items: [USER], waits: [wait] }
  render(space, (m) => sent.push(m))
  expect(bar()!.textContent).toContain('Browser: Log in to GitHub')
  act(() => [...bar()!.querySelectorAll('button')].find((b) => b.textContent === 'Done')!.click())
  expect(sent.at(-1)).toEqual({ type: 'extension.wait.answer', chatId: 'p1', extension: 'browser', button: 'done' })

  render({ ...SPACE, status: 'running' as const, items: [USER] }, (m) => sent.push(m), {
    chats: [worker({ status: 'waiting', items: [USER], waits: [wait] })],
  })
  expect(bar()!.textContent).toContain('Subagent Fix tests: Browser: Log in to GitHub')
  act(() => [...bar()!.querySelectorAll('button')].find((b) => b.textContent === 'Open browser')!.click())
  expect(sent.at(-1)).toEqual({ type: 'extension.wait.answer', chatId: 's1', extension: 'browser', button: 'open' })

  render({ ...SPACE, items: [USER] }, () => {})
  expect(bar()).toBeNull()
})

test("a wait's closing button hides the bar on the click, before the core ends the wait, and can't be clicked twice", () => {
  const sent: ClientMessage[] = []
  const wait = {
    extension: 'browser',
    text: 'Browser: Look at the chart',
    buttons: [
      { id: 'open', label: 'Open browser' },
      { id: 'done', label: 'Done', primary: true, closes: true },
    ],
  }
  const bar = () => container.querySelector('[aria-label="Waiting for you"]')
  const button = (label: string) => [...bar()!.querySelectorAll('button')].find((b) => b.textContent === label)!
  const space = { ...SPACE, status: 'waiting' as const, items: [USER], waits: [wait] }
  render(space, (m) => sent.push(m))
  // A button that doesn't close leaves the bar up.
  act(() => button('Open browser').click())
  expect(bar()).not.toBeNull()
  act(() => button('Done').click())
  expect(sent.filter((m) => m.type === 'extension.wait.answer' && m.button === 'done')).toHaveLength(1)
  // Gone at once, though the core still lists the wait.
  expect(bar()).toBeNull()
  render(space, (m) => sent.push(m))
  expect(bar()).toBeNull()
  // Once the core drops it, the same wait asked again shows again.
  render({ ...space, waits: [] }, (m) => sent.push(m))
  render(space, (m) => sent.push(m))
  expect(bar()!.textContent).toContain('Browser: Look at the chart')
})

test("a wait's bar steps aside while its extension's card is on screen, and comes back once it scrolls away", () => {
  // jsdom has no IntersectionObserver: a stand-in that the test drives as scrolling would.
  const observers: { target?: Element; root: Element | null; call: (entries: Partial<IntersectionObserverEntry>[]) => void }[] = []
  class FakeObserver {
    record: (typeof observers)[number]
    constructor(call: (entries: Partial<IntersectionObserverEntry>[]) => void, options: IntersectionObserverInit = {}) {
      this.record = { root: (options.root as Element | null) ?? null, call }
      observers.push(this.record)
    }
    observe(target: Element) {
      this.record.target = target
    }
    disconnect() {
      observers.splice(observers.indexOf(this.record), 1)
    }
  }
  const before = globalThis.IntersectionObserver
  Object.assign(globalThis, { IntersectionObserver: FakeObserver })
  try {
    const wait = { extension: 'plan', text: 'Plan ready', buttons: [{ id: 'show', label: 'Show plan', primary: true }] }
    const old: Item = { kind: 'note', text: 'An old plan', extension: 'plan', view: { id: 'card', key: 'p1' } }
    const waiting: Item = { kind: 'note', text: 'The plan', extension: 'plan', view: { id: 'card', key: 'p2' } }
    const bar = () => container.querySelector('[aria-label="Waiting for you"]')
    render({ ...SPACE, status: 'waiting' as const, items: [USER, old, REPLY, waiting], waits: [wait] })
    expect(bar()!.textContent).toContain('Plan ready')
    // Each card is watched by its own observer; found by the card's text (the extension can't draw here, so it shows).
    const watching = (key: string) => observers.find((o) => o.target?.textContent === (key === 'p1' ? 'An old plan' : 'The plan'))!
    // It watches inside the transcript's own scroller, not the whole window (the box would cover the card there).
    expect(watching('p2').root?.hasAttribute('data-transcript-scroller')).toBe(true)
    const show = (key: string, ratio: number) =>
      act(() => watching(key).call([{ isIntersecting: ratio > 0, intersectionRatio: ratio, intersectionRect: { height: ratio * 100 } as DOMRectReadOnly }]))
    // An older card of the same extension on screen doesn't count: the bar points at the newest.
    show('p1', 1)
    expect(bar()).not.toBeNull()
    // The waiting card a sliver in view still leaves the bar; mostly in view, it steps aside.
    show('p2', 0.2)
    expect(bar()).not.toBeNull()
    show('p2', 0.8)
    expect(bar()).toBeNull()
    show('p2', 0)
    expect(bar()!.textContent).toContain('Plan ready')
  } finally {
    Object.assign(globalThis, { IntersectionObserver: before })
  }
})

test('an SSH card offers Always allow for its host, in this space or all spaces; other cards do not', async () => {
  const card = (sshHost?: { host: string; key?: string }): Item => ({
    kind: 'permission',
    requestId: 'r1',
    name: 'Bash',
    toolKind: 'shell',
    summary: 'scp',
    input: {},
    outcome: 'pending',
    ...(sshHost && { sshHost }),
  })
  const sent: ClientMessage[] = []
  const host = 'linux.build.eu.example.org'
  render({ status: 'waiting', items: [USER, card({ host, key: '~/.ssh/keys/work' })] }, (m) => sent.push(m))
  const trigger = container.querySelector<HTMLButtonElement>(`[data-always-allow="${host}"]`)!
  expect(trigger.textContent).toContain(`Always allow ${host}`)
  expect(await hintOf(trigger)).toContain(`${host} with the key ~/.ssh/keys/work`)
  for (const [label, trustHost] of [['This space', 'space'], ['All spaces', 'global']] as const) {
    act(() => void trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(items.map((i) => i.textContent)).toEqual(['This space', 'All spaces'])
    act(() => items.find((i) => i.textContent === label)!.click())
    expect(sent.at(-1)).toEqual({ type: 'permission.respond', chatId: 'c1', requestId: 'r1', allow: true, trustHost })
  }

  render({ status: 'waiting', items: [USER, card()] })
  expect(container.querySelector('[data-always-allow]')).toBeNull()
  expect(container.textContent).toContain('Approve')
})

test('the card before a chat messages a space on Allow all offers Always allow, and says what that allows', () => {
  const card = (alwaysMessage?: { chatId: string; name: string }): Item => ({
    kind: 'permission',
    requestId: 'r1',
    name: 'Send a message to "Payments"',
    toolKind: 'other',
    summary: 'Hello',
    input: {},
    outcome: 'pending',
    buttons: { allow: 'Send message', deny: 'Don’t send' },
    ...(alwaysMessage && { alwaysMessage }),
  })
  const sent: ClientMessage[] = []
  const buttons = () => [...container.querySelectorAll<HTMLButtonElement>('[data-request] button')].map((b) => b.textContent)
  render({ name: 'Storefront', status: 'waiting', items: [USER, card({ chatId: 's2', name: 'Payments' })] }, (m) => sent.push(m))
  expect(buttons()).toEqual(['Send message', 'Don’t send', 'Always allow'])
  const always = container.querySelector<HTMLButtonElement>('[data-always-message]')!
  expect(document.getElementById(always.getAttribute('aria-describedby')!)!.textContent).toContain('lets Storefront message Payments without asking')
  act(() => always.click())
  expect(sent.at(-1)).toEqual({ type: 'permission.respond', chatId: 'c1', requestId: 'r1', allow: true, always: true })
  render({ status: 'waiting', items: [USER, card()] })
  expect(buttons()).toEqual(['Send message', 'Don’t send'])
})

test("a subagent's own view shows where its request waits, with a way to the space instead of Approve", () => {
  const select = vi.fn()
  render(worker(), () => {}, { chats: [SPACE], select })
  expect(container.textContent).toContain('Waiting for approval in Space')
  const buttons = [...container.querySelectorAll('button')]
  expect(buttons.some((b) => b.textContent === 'Approve')).toBe(false)
  act(() => buttons.find((b) => b.textContent === 'Go to Space')!.click())
  expect(select).toHaveBeenCalledWith('p1')
})

test("a subagent's question waits in its space, labelled with the subagent, and answering it there resolves it", async () => {
  const sent: ClientMessage[] = []
  const space = { ...SPACE, status: 'running' as const, items: [USER, REPLY] }
  const asking = worker({ items: [USER, question({ questions: [QUESTIONS[0]!] })] })
  render(space, (m) => sent.push(m), { chats: [asking] })
  await layoutChanged()
  const inSpace = () => container.querySelector('[aria-label="Subagent requests"] [data-question]')
  expect(inSpace()!.textContent).toContain(`Subagent Fix tests: ${FORMAT}`)
  scrollTo(0)
  await grow(JUMP_BELOW_PX * 3)
  expect(container.querySelector('[aria-label="Scroll to the question"]')!.className).toContain('text-amber')

  press('2')
  act(() => buttonNamed('Submit').click())
  expect(sent.filter((m) => m.type === 'question.respond')).toEqual([
    { type: 'question.respond', chatId: 's1', requestId: 'q1', answers: { [FORMAT]: ['Detailed'] } },
  ])

  // Answered (here, in the Inbox or anywhere else), it leaves the space.
  render(space, () => {}, { chats: [worker({ status: 'running', items: [USER, question({ outcome: 'answered' })] })] })
  await layoutChanged()
  expect(inSpace()).toBeNull()
})

test("a subagent's own view shows where its question waits, with a way to the space instead of Submit", () => {
  const select = vi.fn()
  render(worker({ items: [USER, question()] }), () => {}, { chats: [SPACE], select })
  expect(card()!.textContent).toContain('Waiting for an answer in Space')
  expect(card()!.hasAttribute('data-waiting-card')).toBe(false)
  expect(container.querySelector('button[role="radio"]:enabled')).toBeNull()
  expect([...container.querySelectorAll('button')].some((b) => b.textContent === 'Submit')).toBe(false)
  act(() => buttonNamed('Go to Space').click())
  expect(select).toHaveBeenCalledWith('p1')
})

test("a subagent shows thinking and tool calls as Settings says, like every chat; old per-chat choices aren't read", () => {
  const steps: Item[] = [tool('done', 'a.txt'), tool('done', 'b.txt', { toolId: 't3' }), tool('done', '', { toolId: 't2' })]
  const sub = worker({ status: 'idle', items: [USER, ...steps, { kind: 'text', text: 'All set' }] })
  render(sub, () => {}, { chats: [SPACE] })
  expect(foldButton()?.textContent).toBe('Ran 3 commands')
  act(() => showStepsIn('p1', true))
  expect(foldButton()?.textContent).toBe('Ran 3 commands')
  act(() => showStepsByDefault(true))
  expect(foldButton()).toBeUndefined()
  localStorage.clear()
  act(() => reloadSteps())
})

test("the sidebar shows a space as waiting while a subagent below it waits for approval", () => {
  const dot = (name: string) =>
    [...container.querySelectorAll('nav button, button')]
      .find((b) => b.textContent?.startsWith(name))
      ?.querySelector('[data-status]')
      ?.getAttribute('data-status')
  const nav = (chats: ChatView[]) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav chats={chats} selectedId="p1" connected send={() => {}} select={() => {}} askName={() => {}} />
          </Tooltip.Provider>
        </LazyMotion>,
      ),
    )
  nav([SPACE, worker()])
  expect(dot('Space')).toBe('waiting')
  expect(dot('Fix tests')).toBe('waiting')
  nav([SPACE, worker({ status: 'running', items: [USER, pendingTool('allowed')] })])
  expect(dot('Space')).toBe('idle')
  // A worker's question counts the same as its permission request.
  nav([SPACE, worker({ items: [USER, question()] })])
  expect(dot('Space')).toBe('waiting')
  nav([SPACE, worker({ status: 'running', items: [USER, question({ outcome: 'answered' })] })])
  expect(dot('Space')).toBe('idle')
})

test("a report cut off by a restart says so in the user's words, one saved before too; any other error shows as it is", () => {
  // As de6e66354 (November 2026) and later versions saved it.
  const old = 'Kothar quit or restarted while it worked, so it was cut off. Its chat is kept: send it a message with send_message to carry on where it stopped, or start a new worker.'
  const now = `${CUT_OFF_BY_RESTART_START} Its chat is kept: clear it with stop_chat.`
  const other = 'The engine stopped: Kothar quit or restarted while it worked'
  const report = (name: string, error: string) => ({ kind: 'report', chatId: name, name, text: 'Half done', error }) as const
  render({ items: [USER, report('Old', old), report('Now', now), report('Other', other)] })
  const words = [...container.querySelectorAll('[data-report-error]')].map((e) => e.textContent)
  const cut = 'Kothar closed before it finished. Its work is kept.'
  expect(words).toEqual([cut, cut, `Ended early: ${other}`])
})

test("a report's reason that's a sentence stands alone under its heading, which already says it failed", () => {
  const report = (name: string, error: string, more = {}) => ({ kind: 'report', chatId: name, name, text: 'Half done', error, ...more }) as const
  render({
    items: [
      USER,
      report('Sentence', 'Claude Code stopped before it finished.'),
      report('Bare', 'Interrupted'),
      report('Code', 'exited with code 1.'),
      report('Space', 'It stopped before it finished.', { space: { reply: true } }),
      report('Research', 'The search failed.', { from: 'research' }),
    ],
  })
  expect(container.querySelector('[data-report-heading]')!.textContent).toBe('Subagent Sentence · failed')
  expect([...container.querySelectorAll('[data-report-error]')].map((e) => e.textContent)).toEqual([
    'Claude Code stopped before it finished.',
    'Ended early: Interrupted',
    'Ended early: exited with code 1.',
    // These headings don't say it failed.
    'Ended early: It stopped before it finished.',
    'Failed: The search failed.',
  ])
})

test('a subagent Kothar closed on says so in its chat, not "Interrupted", and who can carry it on', () => {
  const lead = viewOf({ id: 'p1', name: 'Garden planner' })
  const closed = 'Kothar closed while it was working. Ask “Garden planner” to carry it on.'
  const says = (chat: Partial<ChatView>, chats = [lead]) => {
    render({ worker: true, parentId: 'p1', ...chat }, () => {}, { chats })
    return container.textContent!
  }
  // A quit logs the turn as Interrupted, as a Stop does; a crash is logged at the next start.
  const quit = { kind: 'error', text: 'Interrupted', errorKind: 'interrupted', entry: 1 } as const
  const crash = { kind: 'error', text: 'Kothar quit during this turn', entry: 1 } as const
  for (const end of [quit, crash]) {
    const text = says({ cutOff: true, items: [USER, end] })
    expect(text).toContain(closed)
    expect(text).not.toContain(end.text)
  }
  // Its lead isn't in this window: no id shown.
  expect(says({ cutOff: true, items: [USER, quit] }, [])).toContain('Ask its lead to carry it on.')
  // A Stop, an older core that doesn't say, and a failure of the engine's own stay as they were.
  expect(says({ cutOff: false, items: [USER, quit] })).not.toContain('Kothar closed')
  expect(says({ items: [USER, quit] })).toContain('Interrupted')
  expect(says({ cutOff: true, items: [USER, { kind: 'error', text: 'Out of tokens' }] })).toContain('Out of tokens')
  // Only the end it was cut off at: an earlier Stop in its log was the user's.
  const both = says({ cutOff: true, items: [USER, { ...quit, entry: 1 }, { ...USER, entry: 2 }, { ...quit, entry: 3 }] as Item[] })
  expect(both).toContain('Interrupted')
  expect(both.split('Kothar closed')).toHaveLength(2)
})

test("shows a subagent's report as a report card, not as the user's message", () => {
  const selected: string[] = []
  const report = (chatId: string, name: string, text: string, error?: string) =>
    ({ kind: 'report', chatId, name, text, ...(error && { error }) }) as const
  render(
    { items: [USER, report('s1', 'Docs', 'Found **it**'), report('s2', 'Lint', '', 'Interrupted')] },
    () => {},
    { chats: [viewOf({ id: 's1', name: 'Docs', worker: true, parentId: 'c1' })], select: (id) => selected.push(id) },
  )
  const docs = container.querySelector('[aria-label="Report from subagent Docs"]')!
  expect(docs.textContent).toContain('Subagent Docs · reported')
  expect(docs.querySelector('strong')?.textContent).toBe('it')
  expect(docs.closest('.self-end')).toBeNull()
  const named = (card: Element, name: string) => [...card.querySelectorAll('button')].find((b) => b.textContent === name)
  act(() => named(docs, 'Docs')!.click())
  expect(selected).toEqual(['s1'])

  // A removed worker's name is plain text; a report with no reply says so.
  const lint = container.querySelector('[aria-label="Report from subagent Lint"]')!
  expect(named(lint, 'Lint')).toBeUndefined()
  expect(lint.querySelector('[data-report-heading]')!.textContent).toBe('Subagent Lint · stopped')
  // Why it ended early is a line of its own, whole, never cut with the heading.
  expect(lint.querySelector('[data-report-error]')!.textContent).toBe('Ended early: Interrupted')
  expect(lint.textContent).toContain('No reply')
})

// SA-01: the heading showed the name the core cut at about 40 characters, with the row's room left empty beside it.
test("a subagent's report heading shows its whole task on one line, cut only at the card's edge, all of it in a hint then", async () => {
  const task = 'Check the README for stale links and report back with a list of every broken one'
  const report = { kind: 'report', chatId: 's1', name: 'Check the README for stale links and report…', task, text: 'Done' } as const
  // Its chat is gone (subagents close once they report): the task comes from the report itself.
  render({ items: [USER, report] })
  const card = container.querySelector('[data-report-heading]')!
  expect(card.querySelector('.label-k')?.textContent).toBe('Subagent')
  expect(card.textContent).toBe(`Subagent ${task} · reported`)
  const name = card.querySelector<HTMLElement>('[data-report-name]')!
  expect(name.textContent).toBe(task)
  expect(name.className).toMatch(/\btruncate\b/)
  // Never a hint that repeats what shows whole; the whole task once the card's edge cuts it.
  expect(await hintOf(name)).toBeUndefined()
  act(() => name.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })))
  // jsdom draws no CSS, so the cut the truncate class makes is set by hand.
  name.style.overflowX = 'hidden'
  Object.defineProperty(name, 'scrollWidth', { configurable: true, value: 900 })
  Object.defineProperty(name, 'clientWidth', { configurable: true, value: 300 })
  expect(await hintOf(name)).toBe(task)
})

test("an older report with no task kept finds it in the subagent's chat name, else its Started subagent step", () => {
  const task = 'Check the README for stale links and report back with a list of every broken one'
  const report = { kind: 'report', chatId: 's1', name: 'Check the README for stale links and report…', text: 'Done' } as const
  render({ items: [USER, report] }, () => {}, { chats: [viewOf({ id: 's1', name: task, worker: true, parentId: 'c1' })] })
  expect(container.querySelector('[data-report-name]')!.textContent).toBe(task)
  const started: Item = {
    kind: 'tool',
    toolId: 't1',
    name: 'mcp__kothar__spawn_subagent',
    summary: '',
    input: { task },
    state: 'done',
    output: '{"chatId":"s1"}',
  }
  render({ items: [USER, started, report] })
  expect(container.querySelector('[data-report-name]')!.textContent).toBe(task)
  // Nothing to find it in: the short name, as before.
  render({ items: [USER, report] })
  expect(container.querySelector('[data-report-name]')!.textContent).toBe(report.name)
})

// SA-03: once a subagent reports, its chat closes, and its name just stopped being a link with nothing saying why.
test("a report's ⋯ opens the subagent's chat while it's there, and says why not once it closed", () => {
  const selected: string[] = []
  const report = (chatId: string, name: string, entry: number) => ({ kind: 'report', chatId, name, text: 'Done', entry }) as const
  render({ items: [USER, report('s1', 'Docs', 1), report('s2', 'Lint', 2)] }, () => {}, {
    chats: [viewOf({ id: 's1', name: 'Docs', worker: true, parentId: 'c1' })],
    select: (id) => selected.push(id),
  })
  const option = (card: string) => {
    const more = container.querySelector(`[aria-label="Report from subagent ${card}"]`)!.querySelector<HTMLElement>('[aria-label="More for this report"]')!
    act(() => more.click())
    return [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.startsWith('Open subagent chat'))!
  }
  const open = option('Docs')
  expect(open.getAttribute('aria-disabled')).not.toBe('true')
  act(() => open.click())
  expect(selected).toEqual(['s1'])
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  const closed = option('Lint')
  expect(closed.getAttribute('aria-disabled')).toBe('true')
  // Not highlighted as if it would run: the highlight starts on the first entry that works, and the pointer and
  // arrows pass over it.
  expect(closed.getAttribute('aria-selected')).toBe('false')
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  const highlighted = options.filter((o) => o.getAttribute('aria-selected') === 'true')
  expect(highlighted.every((o) => o.getAttribute('aria-disabled') !== 'true')).toBe(true)
  act(() => void closed.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })))
  expect(closed.getAttribute('aria-selected')).toBe('false')
  const list = closed.closest<HTMLElement>('[role="listbox"]')!
  for (const key of ['ArrowDown', 'ArrowUp', 'ArrowUp', 'Home', 'End']) {
    act(() => void list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
    expect(closed.getAttribute('aria-selected')).toBe('false')
  }
  // The disabled item's hint, which the Actions list shows on hover, says why.
  expect(openSubagentItem(undefined)).toMatchObject({ label: 'Open subagent chat', disabledReason: SUBAGENT_CLOSED })
})

// Spaces that see each other: a message another space's agent sent, and the reply to one this space sent.
test("a message from another space is its own block, From and the space's name, never the user's words; its reply reads Reply from", () => {
  const selected: string[] = []
  const asked = { kind: 'report', chatId: 'p2', name: 'Payments', text: 'What does the webhook need?', space: {}, entry: 1 } as const
  const answered = { kind: 'report', chatId: 'p2', name: 'Payments', text: 'A **signing** secret.', space: { reply: true }, entry: 2 } as const
  render({ items: [USER, asked, answered] }, () => {}, { chats: [viewOf({ id: 'p2', name: 'Payments' })], select: (id) => selected.push(id) })
  const from = container.querySelector('[aria-label="Message from space Payments"]')!
  expect(from.querySelector('[data-report-heading]')!.textContent).toBe('From Payments')
  expect(from.querySelector('.label-k')!.textContent).toBe('From')
  expect(from.closest('.self-end')).toBeNull()
  expect(container.querySelector('[aria-label="Report from subagent Payments"]')).toBeNull()
  const reply = container.querySelector('[aria-label="Reply from space Payments"]')!
  expect(reply.querySelector('[data-report-heading]')!.textContent).toBe('Reply from Payments')
  expect(reply.querySelector('strong')?.textContent).toBe('signing')
  // The name opens that space, and so does Open space in its ⋯ while the space is there.
  act(() => [...from.querySelectorAll('button')].find((b) => b.textContent === 'Payments')!.click())
  expect(selected).toEqual(['p2'])
  act(() => from.querySelector<HTMLElement>('[aria-label="More for this message"]')!.click())
  const open = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.startsWith('Open space'))!
  act(() => open.click())
  expect(selected).toEqual(['p2', 'p2'])
  expect(openSpaceItem(undefined)).toMatchObject({ label: 'Open space', disabledReason: SPACE_GONE })
})

test("a space's reply that never came says why on its own line, as No reply, not as a turn that ended early", () => {
  const gone = 'That space was deleted before it answered.'
  render({ items: [USER, { kind: 'report', chatId: 'p2', name: 'Payments', text: '', error: gone, space: { reply: true }, entry: 1 }] })
  const reply = container.querySelector('[aria-label="Reply from space Payments"]')!
  expect(reply.querySelector('[data-report-error]')!.textContent).toBe(`No reply: ${gone}`)
  // One that said something before it stopped still reads as ended early.
  render({ items: [USER, { kind: 'report', chatId: 'p2', name: 'Payments', text: 'Port 43', error: 'Interrupted', space: { reply: true }, entry: 1 }] })
  expect(container.querySelector('[aria-label="Reply from space Payments"] [data-report-error]')!.textContent).toBe('Ended early: Interrupted')
})

// jsdom has no layout, so these check the classes that keep the transcript from scrolling sideways at a narrow width.
test('the transcript never scrolls sideways, and a long report heading is cut on one line instead of widening it', () => {
  const long = 'Claude Code exited with code 143 while running a very long command'
  render({ items: [USER, { kind: 'report', chatId: 's1', name: 'Make Kothar subagents hands-off for the…', text: '', error: long }] })
  const list = container.querySelector('[class*="overflow-anchor"]')!
  expect(list.className).toContain('overflow-x-hidden')
  // Gutters on both edges keep the column centred under a visible scrollbar, in line with the composer.
  expect(list.className).toContain('[scrollbar-gutter:stable_both-edges]')
  const name = container.querySelector('[data-report-name]')!
  // The name shrinks and is cut (…) on one line; the heading keeps room for 16ch of it, so it never collapses into a
  // column of word pieces (on a phone it has a line of its own), and its set min-width lets the one-line name be cut instead of widening the card.
  expect(container.querySelector('[data-report-heading]')!.className).toContain('min-w-[min(34ch,calc(100%-144px))]')
  expect(name.parentElement!.className).toMatch(/\bmin-w-0\b/)
  expect(name.className).toMatch(/\btruncate\b/)
  expect(name.className).not.toMatch(/anywhere|break-all/)
  expect(container.querySelector('[data-report-error]')!.textContent).toBe(`Ended early: ${long}`)
})

// The squeeze Bill saw: folded, a report's grey preview took the row and left its name a 50 px column split mid-word.
test('a folded report gives its name the room first: the preview takes only what is left', () => {
  localStorage.clear()
  reloadSteps()
  const name = 'Research: Design philosophy research for Kothar, a macOS desktop app for driving coding agents'
  const text = `Research mx8kgl70: ${'a long first line of the report that runs on and on '.repeat(20)}`
  render({ items: [USER, { kind: 'report', chatId: 's1', name, text, from: 'deep-research' }] })
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Fold report"]')!.click())
  const heading = container.querySelector('[data-report-heading]')!
  const preview = container.querySelector('[data-report-preview]')!
  expect(heading.textContent).toBe(name)
  expect(heading.className).toContain('min-w-[min(34ch,calc(100%-144px))]')
  expect(heading.className).not.toMatch(/\bmin-w-0\b|anywhere|break-all/)
  // Basis 0 and grow: the preview never competes with the name for its width, and it's cut off rather than wrapped.
  expect(preview.className).toMatch(/\bbasis-0\b/)
  expect(preview.className).toMatch(/\bflex-1\b/)
  expect(preview.className).toMatch(/\btruncate\b/)
})

test('a report card folds and unfolds on click, and remembers it', () => {
  localStorage.clear()
  reloadSteps()
  const items: Item[] = [USER, { kind: 'report', chatId: 's1', name: 'Docs', text: '## Found **it**\n\nMore detail' }]
  render({ items })
  const card = () => container.querySelector('[aria-label="Report from subagent Docs"]')!
  const chevron = () => card().querySelector<HTMLButtonElement>('button[aria-expanded]')!
  expect(chevron().getAttribute('aria-expanded')).toBe('true')
  expect(card().textContent).toContain('More detail')

  act(() => chevron().click())
  expect(chevron().getAttribute('aria-expanded')).toBe('false')
  expect(chevron().getAttribute('aria-label')).toBe('Unfold report')
  const preview = [...card().querySelectorAll('button')].at(-1)!
  expect(preview.textContent).toBe('Found it')

  // The choice survives a reload, for this card only.
  act(() => reloadSteps())
  render({ items })
  expect(chevron().getAttribute('aria-expanded')).toBe('false')
  render({ id: 'c2', items })
  expect(chevron().getAttribute('aria-expanded')).toBe('true')

  render({ items })
  act(() => [...card().querySelectorAll('button')].at(-1)!.click())
  expect(chevron().getAttribute('aria-expanded')).toBe('true')
  expect(card().textContent).toContain('More detail')
  localStorage.clear()
  reloadSteps()
})

test('subagent reports fold by default from Settings, the one place that chooses it', () => {
  Element.prototype.scrollIntoView = vi.fn()
  localStorage.clear()
  reloadSteps()
  const items: Item[] = [USER, { kind: 'report', chatId: 's1', name: 'Docs', text: 'Found it\n\nMore detail' }]
  const expanded = () =>
    container
      .querySelector('[aria-label="Report from subagent Docs"] button[aria-expanded]')!
      .getAttribute('aria-expanded')
  render({ items }, () => {}, { contextOpen: true })
  expect(expanded()).toBe('true')

  act(() => showReportsByDefault(false))
  expect(expanded()).toBe('false')

  expect(container.querySelector('aside button[aria-label="Subagent reports"]')).toBeNull()
  act(() => showReportsByDefault(true))
  expect(expanded()).toBe('true')
  localStorage.clear()
  reloadSteps()
})

// The queue loads once a chat first has something queued (chat.tsx): its list shows once it has.
const queuedList = async () => {
  await until(
    async () => {
      await act(async () => {})
      return container.querySelector('[aria-label="Queued messages"]') !== null
    },
    { what: 'the queue to load' },
  )
  return container.querySelector('[aria-label="Queued messages"]')!
}

test("labels a queued subagent report as the subagent's", async () => {
  const queue = [{ id: 'q1', text: 'Found it', report: { chatId: 's1', name: 'Docs' } }]
  render({ status: 'running', items: [USER], queue })
  const queued = await queuedList()
  expect(queued.textContent).toContain('Subagent Docs reported:Found it')
})

test('the empty composer starts one line high', () => {
  render({})
  const box = container.querySelector('textarea')!
  expect(box.rows).toBe(1)
  expect(box.className).toContain('min-h-[calc(1lh+16px)]')
  expect(box.className).not.toContain('min-h-[calc(2lh')
})

test('an unsent message stays in its chat across a switch and a reload, and is cleared once sent', () => {
  localStorage.clear()
  const box = () => container.querySelector('textarea')!
  const write = (text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
      box().dispatchEvent(new Event('input', { bubbles: true }))
    })
  const reopen = (id: string, send?: (m: ClientMessage) => void) => {
    act(() => root.render(<></>))
    render({ id }, send)
  }
  render({ id: 'c1' })
  write('half a thought')
  reopen('c2')
  expect(box().value).toBe('')
  write('other chat')
  reopen('c1')
  expect(box().value).toBe('half a thought')
  expect(JSON.parse(localStorage.getItem('kothar.drafts')!)).toEqual({ c1: 'half a thought', c2: 'other chat' })
  const sent: ClientMessage[] = []
  reopen('c1', (m) => sent.push(m))
  act(() => box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(sent.filter((m) => m.type === 'chat.send')).toEqual([{ type: 'chat.send', chatId: 'c1', text: 'half a thought', draft: true }])
  expect(box().value).toBe('')
  reopen('c1')
  expect(box().value).toBe('')
  reopen('c2')
  expect(box().value).toBe('other chat')
  localStorage.clear()
})

test('a draft is saved once typing pauses, and a message queued during a turn clears it', () => {
  localStorage.clear()
  fakeClock()
  const box = () => container.querySelector('textarea')!
  render({ status: 'running' })
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), 'later')
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(localStorage.getItem('kothar.drafts')).toBeNull()
  act(() => vi.advanceTimersByTime(DRAFT_SAVE_MS))
  expect(localStorage.getItem('kothar.drafts')).toContain('later')
  act(() => box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(localStorage.getItem('kothar.drafts')).toBeNull()
  vi.useRealTimers()
})

test('while a turn runs, Enter steers when the engine can and ⌥Enter queues; otherwise Enter queues', () => {
  const sent: ClientMessage[] = []
  const shimmer = () => container.querySelector('[data-composer] .shimmer')?.textContent
  render({ status: 'running', steers: true, items: [USER] }, (m) => sent.push(m), { steering: true })
  expect(shimmer()).toBe('Type to add something')
  type('use y')
  type('then z', { altKey: true })
  render({ status: 'running', items: [USER] }, (m) => sent.push(m))
  expect(shimmer()).toBe('Working… Enter sends it next')
  type('plain')
  render({ status: 'idle', items: [USER] }, (m) => sent.push(m), { steering: true })
  type('fresh')
  expect(sent.filter((m) => m.type === 'chat.send')).toEqual([
    { type: 'chat.send', chatId: 'c1', text: 'use y', steer: true, draft: true },
    { type: 'chat.send', chatId: 'c1', text: 'then z', draft: true },
    { type: 'chat.send', chatId: 'c1', text: 'plain', draft: true },
    { type: 'chat.send', chatId: 'c1', text: 'fresh', draft: true },
  ])
})

test('a steering message waits in the queue with no way to take it back, then shows in place marked as sent mid-turn', async () => {
  const queue = [
    { id: 'q1', text: 'use y', steering: true as const },
    { id: 'q2', text: 'later' },
  ]
  render({ status: 'running', items: [USER], queue }, () => {}, { steering: true })
  const queued = await queuedList()
  expect(queued.textContent).toContain('Joins in at the next step:use y')
  expect(queued.textContent).toContain("can't be taken back")
  expect(queued.querySelectorAll('[aria-label="Remove queued message"]')).toHaveLength(1)
  expect(queued.textContent).toContain('Sends when this reply is done')
  const items: Item[] = [USER, tool('done', 'a'), { kind: 'user', text: 'use y', midTurn: true }]
  render({ status: 'running', items, queue: [] }, () => {}, { steering: true })
  expect(container.textContent).toContain('Sent while it worked')
})

test("the composer offers every engine's models, grouped, and picking one on another engine pins the chat to it", () => {
  Element.prototype.scrollIntoView = vi.fn()
  const engines: EngineInfo[] = [
    { id: 'cc', name: 'Claude Code', enabled: true, installed: true, signedIn: true, thinking: ['low', 'high'], models: [{ id: 'opus', label: 'Opus' }] },
    { id: 'pi', enabled: true, installed: true, signedIn: true, thinking: ['off', 'high'], models: [{ id: 'p/one', label: 'One' }] },
  ]
  const sent: ClientMessage[] = []
  // The core sends what the chat runs; the composer only shows it.
  const run = { engine: 'cc', model: 'opus', thinking: 'high' as const }
  render({ engine: 'cc', thinking: 'high', run }, (m) => sent.push(m), { engines })
  const select = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  // Only the model's own name; the engine is in the hint and the menu's headings. High isn't Claude Code's default level
  // (none given: medium, snapped to the cheaper of low and high), so the chip names it.
  expect(select('Model').textContent).toBe('Opus · High')
  expect(container.querySelector('button[aria-label="Thinking"]')).toBeNull()
  expect(container.querySelector('button[aria-label="Engine"]')).toBeNull()
  act(() => select('Model').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  // Only engines' models, grouped by engine.
  expect([...document.querySelectorAll('[role="group"]')].map((g) => g.firstElementChild?.textContent)).toEqual(['Claude Code', 'pi'])
  // The thinking level is picked in the same menu, under the models.
  const levels = [...document.querySelectorAll<HTMLButtonElement>('[data-select-footer] [role="radio"]')]
  expect(levels.map((l) => [l.textContent, l.getAttribute('aria-checked')])).toEqual([
    ['Low', 'false'],
    ['High', 'true'],
  ])
  act(() => levels[0]!.click())
  expect(sent.at(-1)).toEqual({ type: 'chat.setModel', chatId: 'c1', engine: 'cc', model: 'opus', thinking: 'low' })
  const item = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.replace('✓', '') === 'One')!
  act(() => item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  // The chat's own level carries over, since pi's model takes it too.
  expect(sent.at(-1)).toEqual({ type: 'chat.setModel', chatId: 'c1', engine: 'pi', model: 'p/one', thinking: 'high' })
})

test("the Model chip names the thinking level only when it isn't the model's default, and never cuts its text", () => {
  const engines: EngineInfo[] = [
    { id: 'cc', name: 'Claude Code', enabled: true, installed: true, signedIn: true, thinking: ['low', 'high'], defaultThinking: 'high', models: [{ id: 'opus', label: 'Opus' }] },
  ]
  render({ engine: 'cc', run: { engine: 'cc', model: 'opus', thinking: 'high' } }, () => {}, { engines })
  const chip = () => container.querySelector<HTMLButtonElement>('button[aria-label="Model"]')!
  expect(chip().textContent).toBe('Opus')
  expect(chip().querySelector('.truncate')).toBeNull()
  render({ engine: 'cc', run: { engine: 'cc', model: 'opus', thinking: 'low' } }, () => {}, { engines })
  expect(chip().textContent).toBe('Opus · Low')
})

test("the composer's Model chip searches a long list of models (model-search.test.tsx has the rest)", () => {
  Element.prototype.scrollIntoView = vi.fn()
  const models = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `Model ${i}` }))
  const engines: EngineInfo[] = [{ id: 'cc', name: 'Claude Code', enabled: true, installed: true, signedIn: true, models }]
  const sent: ClientMessage[] = []
  render({ engine: 'cc', run: { engine: 'cc', model: 'm0' } }, (m) => sent.push(m), { engines })
  const chip = container.querySelector<HTMLButtonElement>('button[aria-label="Model"]')!
  act(() => chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const box = document.querySelector<HTMLInputElement>('input[aria-label="Search models"]')!
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    set.call(box, '11')
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(['Model 11'])
  act(() => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(sent.at(-1)).toMatchObject({ type: 'chat.setModel', chatId: 'c1', engine: 'cc', model: 'm11' })
})

test("a chat whose own model can't run says so and offers to go back to Settings' models", () => {
  const engines: EngineInfo[] = [
    { id: 'cc', enabled: true, installed: true, signedIn: true, models: [{ id: 'opus', label: 'Opus' }] },
  ]
  const modelLists: ModelLists = { chat: [{ engine: 'cc', model: 'opus' }], planning: [], searching: [], workers: [] }
  const sent: ClientMessage[] = []
  render({ engine: 'cc', model: 'gone' }, (m) => sent.push(m), { engines, modelLists })
  expect(container.textContent).toContain('cc no longer offers gone. Pick another model.')
  const back = [...container.querySelectorAll('button')].find((b) => b.textContent === "Use Settings' models")!
  act(() => back.click())
  expect(sent.at(-1)).toEqual({ type: 'chat.setModel', chatId: 'c1' })
})

test("an extension's card stays in view when the turn folds, and opens its panel on what it's about", () => {
  const sent: ClientMessage[] = []
  const tool = (toolId: string): Item => ({ kind: 'tool', toolId, name: 'create_artifact', summary: '', state: 'done', output: '' })
  const card: Item = {
    kind: 'note',
    text: 'Made the artifact',
    extension: 'artifacts',
    panel: 'artifacts',
    action: { name: 'open', value: 'chart' },
    card: { title: 'Sales chart', badge: 'Chart', detail: 'v2' },
  }
  const panels = [{ extension: 'artifacts', id: 'artifacts', title: 'Artifacts', placement: 'dock' as const }]
  render({ items: [USER, tool('t1'), card, tool('t2'), { kind: 'text', text: 'Done' }] }, (m) => sent.push(m), {
    extensionUi: { chatId: 'c1', panels, commands: [] },
  })
  const shown = container.querySelector('[data-note-card]') as HTMLButtonElement
  expect(shown.textContent).toContain('Sales chart')
  expect(shown.textContent).toContain('Chart')
  expect(shown.textContent).toContain('v2')
  expect(container.textContent).toContain('Used 2 tools')
  act(() => shown.click())
  expect(sent).toContainEqual({
    type: 'extension.panel.action',
    chatId: 'c1',
    extension: 'artifacts',
    panel: 'artifacts',
    action: { name: 'open', value: 'chart' },
  })
  expect(currentDock('c1').open).toBe('extension:artifacts/artifacts')
  act(() => openDock(null, 'c1'))
})

test("an extension's card shows its icon buttons: each sends to its panel and opens it, unless it says not to", () => {
  const sent: ClientMessage[] = []
  const at = { space: 's', slug: 'lesson', version: 1 }
  const card: Item = {
    kind: 'note',
    text: 'Made the artifact',
    extension: 'artifacts',
    panel: 'library',
    action: { name: 'show', value: at },
    card: {
      title: 'Lesson',
      badge: 'HTML',
      buttons: [
        { label: 'Expand', icon: 'maximize', panel: 'page', action: { name: 'expand', value: at } },
        { label: 'Open in browser', icon: 'external', panel: 'page', open: false, action: { name: 'browser', value: at } },
      ],
    },
  }
  const panels = [
    { extension: 'artifacts', id: 'library', title: 'Artifacts', placement: 'popup' as const },
    { extension: 'artifacts', id: 'page', title: 'Artifact', placement: 'popup' as const, size: 'full' as const },
  ]
  render({ items: [USER, card] }, (m) => sent.push(m), { extensionUi: { chatId: 'c1', panels, commands: [] } })
  const named = (label: string) => container.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement
  act(() => named('Open in browser').click())
  expect(sent.at(-1)).toEqual({ type: 'extension.panel.action', chatId: 'c1', extension: 'artifacts', panel: 'page', action: { name: 'browser', value: at } })
  expect(currentPopup()).toBeNull()
  act(() => named('Expand').click())
  expect(sent.at(-1)).toEqual({ type: 'extension.panel.action', chatId: 'c1', extension: 'artifacts', panel: 'page', action: { name: 'expand', value: at } })
  expect(currentPopup()).toBe('extension:artifacts/page')
  // The rest of the card still opens the library.
  act(() => (container.querySelector('[data-card-open]') as HTMLButtonElement).click())
  expect(sent.at(-1)).toMatchObject({ panel: 'library', action: { name: 'show', value: at } })
  act(() => openPopup(null))
})

test("a card button's keys press it while focus is on the card, and show on hover", () => {
  const sent: ClientMessage[] = []
  const at = { space: 's', slug: 'lesson', version: 1 }
  const card: Item = {
    kind: 'note',
    text: 'Made the artifact',
    extension: 'artifacts',
    panel: 'library',
    action: { name: 'show', value: at },
    card: {
      title: 'Lesson',
      buttons: [
        { label: 'Expand', icon: 'maximize', panel: 'page', action: { name: 'expand', value: at }, keys: 'Mod+Shift+F' },
        // Keys an app shortcut has (⌘O, Search) do nothing and show nothing.
        { label: 'Open in browser', icon: 'external', panel: 'page', open: false, action: { name: 'browser', value: at }, keys: 'Mod+O' },
      ],
    },
  }
  const panels = [
    { extension: 'artifacts', id: 'library', title: 'Artifacts', placement: 'popup' as const },
    { extension: 'artifacts', id: 'page', title: 'Artifact', placement: 'popup' as const, size: 'full' as const },
  ]
  render({ items: [USER, card] }, (m) => sent.push(m), { extensionUi: { chatId: 'c1', panels, commands: [] } })
  const opener = container.querySelector('[data-card-open]') as HTMLButtonElement
  const keydown = (key: string, init: KeyboardEventInit) =>
    act(() => void opener.dispatchEvent(new KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true, ...init })))
  const before = sent.length
  keydown('o', { ctrlKey: true })
  expect(sent.length).toBe(before)
  keydown('F', { ctrlKey: true, shiftKey: true })
  expect(sent.at(-1)).toEqual({ type: 'extension.panel.action', chatId: 'c1', extension: 'artifacts', panel: 'page', action: { name: 'expand', value: at } })
  expect(currentPopup()).toBe('extension:artifacts/page')
  act(() => openPopup(null))
  const expand = container.querySelector('[aria-label="Expand"]') as HTMLButtonElement
  // Tabbed to: a tooltip opens on focus the user moved there.
  act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' })))
  act(() => expand.focus())
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(`Expand (${formatBinding('Mod+Shift+F')})`)
})

test("extensions' message actions sit beside Copy on messages with a log entry, marked ones stay shown", () => {
  const sent: ClientMessage[] = []
  const messageActions = [
    { extension: 'pins', id: 'pin', label: 'Pin', activeLabel: 'Unpin', icon: 'pin' as const, kinds: ['user' as const, 'work' as const, 'talk' as const], marked: [2] },
    { extension: 'stars', id: 'star', label: 'Star', icon: 'star' as const, kinds: ['talk' as const], marked: [] },
  ]
  render(
    {
      items: [
        { kind: 'user', text: 'Hi', entry: 0 },
        { kind: 'text', text: 'Hello', entry: 2 },
        { kind: 'user', text: 'Not logged yet' },
      ],
    },
    (m) => sent.push(m),
    { extensionUi: { chatId: 'c1', panels: [], commands: [], messageActions } },
  )
  const buttons = (selector: string) => [...container.querySelectorAll<HTMLButtonElement>(`[data-entry="${selector}"] [data-message-action]`)]
  expect(buttons('0').map((b) => b.getAttribute('aria-label'))).toEqual(['Pin'])
  expect(buttons('2').map((b) => b.getAttribute('aria-label'))).toEqual(['Unpin', 'Star'])
  // Marked: in view without hover, and filled.
  const unpin = buttons('2')[0]!
  expect(unpin.dataset.marked).toBe('true')
  expect(unpin.className).not.toContain('opacity-0')
  expect(buttons('0')[0]!.className).toContain('opacity-0')
  expect(buttons('0')[0]!.className).toContain('focus-visible:opacity-100')
  // A message the view can't place in the log gets none.
  expect(container.querySelectorAll('[data-message-action]')).toHaveLength(3)
  act(() => unpin.click())
  expect(sent.at(-1)).toEqual({ type: 'extension.message.action', chatId: 'c1', extension: 'pins', action: 'pin', entry: 2 })
})

test("extensions' message details fold under the messages they list, closed whatever the steps setting, drawn once opened", () => {
  act(() => showStepsByDefault(true))
  const sent: ClientMessage[] = []
  const messageDetails = [{ extension: 'inspector', id: 'sent', label: 'What was sent', kinds: ['user' as const], entries: [0] }]
  const chat = {
    items: [
      { kind: 'user', text: 'Hi', entry: 0 },
      { kind: 'text', text: 'Hello', entry: 1 },
      { kind: 'user', text: 'Not recorded', entry: 2 },
    ] as Item[],
  }
  const extensionUi = { chatId: 'c1', panels: [], commands: [], messageDetails }
  render(chat, (m) => sent.push(m), { extensionUi })
  const rows = () => [...container.querySelectorAll<HTMLElement>('[data-message-detail="inspector:sent"]')]
  // Only on the entry it lists, and not on the reply.
  expect(rows()).toHaveLength(1)
  expect(container.querySelector('[data-entry="0"] [data-message-detail]')).not.toBeNull()
  const button = rows()[0]!.querySelector('button')!
  expect(button.textContent).toBe('What was sent')
  expect(button.getAttribute('aria-expanded')).toBe('false')
  // Folded: nothing asked of the core.
  expect(sent.some((m) => m.type === 'extension.detail.get')).toBe(false)
  act(() => button.click())
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(sent.filter((m) => m.type === 'extension.detail.get')).toEqual([
    { type: 'extension.detail.get', chatId: 'c1', extension: 'inspector', detail: 'sent', entry: 0 },
  ])
  expect(rows()[0]!.textContent).toContain('Loading')
  render(chat, (m) => sent.push(m), {
    extensionUi,
    detailViews: { 'c1/inspector/sent/0': { view: { type: 'text', text: 'Kothar core: where agents may write' } } },
  })
  expect(rows()[0]!.textContent).toContain('Kothar core: where agents may write')
  act(() => button.click())
  expect(button.getAttribute('aria-expanded')).toBe('false')
  act(() => showStepsByDefault(false))
})

describe('the + in the message box', () => {
  const research = { extension: 'deep-research', id: 'research', label: 'Deep research', icon: 'search' as const, on: false, hint: 'Research your next message in depth' }
  const plan = { extension: 'plan', id: 'plan', label: 'Plan first', icon: 'book' as const, on: false, hint: 'The agent only reads and proposes a plan' }
  const trigger = () => container.querySelector<HTMLButtonElement>('[data-composer-more]')!
  const chip = () => container.querySelector<HTMLElement>('[data-mode-chip]')
  const open = () =>
    act(() => {
      trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
  const items = () => [...document.querySelectorAll<HTMLElement>('[data-mode]')]
  const item = (key: string) => items().find((i) => i.dataset.mode === key)!
  const show = (toggles: ComposerToggleInfo[], send: (m: ClientMessage) => void = () => {}, chatId = 'c1') =>
    render({}, send, { extensionUi: { chatId, panels: [], commands: [], toggles } })

  test('is the box’s one button for files and modes at every width, listing every mode extensions offer', () => {
    // A mode from any extension, stock or installed, is listed the same way.
    const shout = { extension: 'shouty', id: 'shout', label: 'Shout', on: false }
    show([research, plan, shout])
    expect(container.querySelector('[data-composer-toolbar] button')).toBe(trigger())
    expect(trigger().className).not.toMatch(/hidden|@max/)
    expect(container.querySelectorAll('[data-composer-toolbar] [aria-label^="Attach files"]')).toHaveLength(1)
    open()
    expect(document.querySelector('[role^="menuitem"]')!.textContent).toBe('Attach files…')
    expect(items().map((i) => i.textContent)).toEqual([expect.stringContaining('Deep research'), expect.stringContaining('Plan first'), 'Shout'])
    expect(items().map((i) => i.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false'])
    expect(item('deep-research\nresearch').textContent).toContain('Research your next message in depth')
  })

  test('Attach files… opens the file picker', () => {
    show([plan])
    const picked = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    open()
    act(() => document.querySelector<HTMLElement>('[role^="menuitem"]')!.click())
    expect(picked).toHaveBeenCalledOnce()
    picked.mockRestore()
  })

  test('picking a mode asks the core for it, and it shows as a chip; its ×, or picking it again, clears it', () => {
    const sent: ClientMessage[] = []
    const off = { type: 'extension.toggle', chatId: 'c1', extension: 'plan', toggle: 'plan', on: false }
    show([research, plan], (m) => sent.push(m))
    expect(chip()).toBeNull()
    open()
    act(() => item('plan\nplan').click())
    expect(sent.at(-1)).toEqual({ ...off, on: true })
    // The core turns the other off and says so; the box shows the one that's on.
    show([research, { ...plan, on: true }], (m) => sent.push(m))
    expect(chip()!.textContent).toBe('Plan first')
    open()
    expect(items().filter((i) => i.getAttribute('aria-checked') === 'true').map((i) => i.dataset.mode)).toEqual(['plan\nplan'])
    act(() => item('plan\nplan').click())
    expect(sent.at(-1)).toEqual(off)
    sent.length = 0
    act(() => chip()!.querySelector<HTMLButtonElement>('button[aria-label="Turn off Plan first"]')!.click())
    expect(sent.at(-1)).toEqual(off)
    // The × goes with the mode, so focus goes to the box.
    expect(document.activeElement).toBe(container.querySelector('[data-composer] textarea'))
  })

  test('the chip goes once the core says the message took the mode', () => {
    show([{ ...research, on: true }, plan])
    expect(chip()!.textContent).toBe('Deep research')
    show([research, plan])
    expect(chip()).toBeNull()
  })

  test('offers files alone when no extension offers a mode, and for another chat', () => {
    for (const [toggles, chatId] of [[[], 'c1'], [[{ ...research, on: true }], 'other']] as const) {
      show([...toggles], () => {}, chatId)
      expect(chip()).toBeNull()
      open()
      expect([...document.querySelectorAll('[role^="menuitem"]')].map((i) => i.textContent)).toEqual(['Attach files…'])
      act(() => root.render(<></>))
    }
  })

  test("its tooltip opens to its left, outside the box, so it never covers the placeholder or what's typed", () => {
    show([research])
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })))
    act(() => trigger().focus())
    expect(document.querySelector('[role="tooltip"]')!.closest('[data-side]')!.getAttribute('data-side')).toBe('left')
  })
})

test("the composer's toolbar wraps its right-hand group whole instead of squeezing or cutting anything", () => {
  const toggles = [{ extension: 'plan', id: 'plan', label: 'Plan first', icon: 'book' as const, on: false }]
  render({}, () => {}, { extensionUi: { chatId: 'c1', panels: [], commands: [], toggles } })
  const toolbar = container.querySelector<HTMLElement>('[data-composer-toolbar]')!
  expect(toolbar.className.split(' ')).toContain('flex-wrap')
  const right = toolbar.querySelector<HTMLElement>('[data-composer-right]')!
  expect(right.className.split(' ')).toContain('shrink-0')
  // Nothing in the row is cut short with an ellipsis.
  expect(toolbar.querySelectorAll('.truncate')).toHaveLength(0)
})

describe('one right-hand column at a time', () => {
  const panels = [{ extension: 'artifacts', id: 'artifacts', title: 'Artifacts', placement: 'dock' as const }]
  const extensionUi = { chatId: 'c1', panels, commands: [] }
  const dock = () => container.querySelector('[data-dock]') as HTMLElement | null
  const sidebar = () => container.querySelector('aside[aria-label="Right sidebar"]') as HTMLElement | null
  // What main.tsx passes as contextOpen, with the user's own open/closed choice for the right sidebar.
  const show = (sidebarOpen: boolean, chat: Partial<ChatView> = {}) => {
    const d = currentDock(chat.id ?? 'c1')
    const contextOpen = rightColumn(sidebarOpen, { open: d.open !== null, panel: d.panel }).sidebar
    render({ items: [USER], ...chat }, () => {}, { extensionUi: { ...extensionUi, chatId: chat.id ?? 'c1' }, contextOpen })
  }
  afterEach(() => act(() => resetDocks()))

  test('opening a beside view hides the right sidebar; closing it brings the sidebar back as it was, at its width', async () => {
    show(true)
    const width = sidebar()!.style.width
    expect(width).toMatch(/px$/)
    act(() => openDock('extension:artifacts/artifacts', 'c1'))
    show(true)
    expect(dock()).not.toBeNull()
    // Its exit animation runs on real frames, which a busy computer slows: wait for it to go, not a guessed 300 ms.
    await vi.waitFor(() => expect(sidebar()).toBeNull())
    act(() => openDock(null, 'c1'))
    show(true)
    expect(sidebar()!.style.width).toBe(width)
    // A sidebar the user had closed stays closed.
    act(() => openDock('extension:artifacts/artifacts', 'c1'))
    act(() => openDock(null, 'c1'))
    show(false)
    // Its exit animation runs on real frames, which a busy computer slows: wait for it to go, not a guessed 300 ms.
    await vi.waitFor(() => expect(sidebar()).toBeNull())
  })

  test('toggling the sidebar swaps it with the beside view, which stays mounted with its scroll', async () => {
    act(() => openDock('extension:artifacts/artifacts', 'c1'))
    show(false)
    const shown = dock()!
    const scroller = shown.querySelector('.overflow-y-auto') as HTMLElement
    scroller.scrollTop = 300
    act(() => panelOverDock(true, 'c1'))
    show(false)
    expect(sidebar()).not.toBeNull()
    // Same element, out of sight and out of reach: not remounted, so a draft in it isn't lost.
    expect(dock()).toBe(shown)
    expect(shown.dataset.hidden).toBe('true')
    expect(shown.hasAttribute('inert')).toBe(true)
    act(() => panelOverDock(false, 'c1'))
    show(false)
    // Its exit animation runs on real frames, which a busy computer slows: wait for it to go, not a guessed 300 ms.
    await vi.waitFor(() => expect(sidebar()).toBeNull())
    expect(dock()).toBe(shown)
    expect(shown.dataset.hidden).toBeUndefined()
    expect(scroller.scrollTop).toBe(300)
  })

  test('each chat keeps its own beside view', async () => {
    act(() => openDock('extension:artifacts/artifacts', 'c1'))
    show(true)
    expect(dock()).not.toBeNull()
    show(true, { id: 'c2' })
    // Its exit animation runs on real frames, which a busy computer slows: wait for it to go, not a guessed 300 ms.
    await vi.waitFor(() => expect(dock()).toBeNull())
    expect(sidebar()).not.toBeNull()
    expect(currentDock('c2').open).toBeNull()
    show(true)
    expect(dock()).not.toBeNull()
  })

  test('a beside view filling the pane stops above a bar waiting for approval', () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 140 })
    try {
      const wait = { extension: 'plan', text: 'Plan: ready', buttons: [{ id: 'approve', label: 'Approve', primary: true }] }
      act(() => openDock('extension:artifacts/artifacts', 'c1'))
      act(() => widenDock(true, 'c1'))
      show(false, { status: 'waiting', waits: [wait] })
      expect(dock()!.dataset.wide).toBe('true')
      expect(dock()!.style.bottom).toBe('140px')
      const approve = [...container.querySelectorAll('[aria-label="Waiting for you"] button')].find((b) => b.textContent === 'Approve')
      expect(dock()!.contains(approve!)).toBe(false)
      // Nothing waiting: it fills the pane down to the bottom, as before.
      show(false)
      expect(dock()!.style.bottom).toBe('')
    } finally {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight
    }
  })
})

test('an undone message comes back to the composer once, before what was typed, with its files', () => {
  localStorage.clear()
  localStorage.setItem('kothar.drafts', JSON.stringify({ c1: 'typed meanwhile' }))
  render({})
  act(() => comeBack({ type: 'chat.undone', chatId: 'c1', text: 'oops, wrong chat', attachments: [{ name: 'a.txt', mimeType: 'text/plain', base64: btoa('contents') }] }, () => {}))
  const area = () => container.querySelector('textarea')!
  expect(area().value).toBe('oops, wrong chat\n\ntyped meanwhile')
  expect(container.querySelector('[aria-label="Attachments"]')!.textContent).toContain('a.txt')
  // It isn't put back again when the chat draws again.
  render({ draft: 'x' })
  expect(area().value).toBe('oops, wrong chat\n\ntyped meanwhile')
  expect(container.querySelectorAll('[aria-label="Attachments"] li')).toHaveLength(1)
  localStorage.clear()
})

test("an undone message brings the cursor to the end of its words; asked again after a reconnect, it doesn't", async () => {
  render({})
  const area = () => container.querySelector('textarea')!
  act(() => comeBack({ type: 'chat.undone', chatId: 'c1', text: 'say it better', attachments: [] }, () => {}))
  await vi.waitFor(() => expect(document.activeElement).toBe(area()))
  expect(area().selectionStart).toBe('say it better'.length)
  // Not from a field the user has gone to meanwhile.
  const field = document.body.appendChild(document.createElement('input'))
  field.focus()
  act(() => comeBack({ type: 'chat.undone', chatId: 'c1', text: 'another', attachments: [] }, () => {}))
  await act(async () => void (await new Promise(requestAnimationFrame)))
  expect(document.activeElement).toBe(field)
  field.remove()
  localStorage.clear()
})

test('the composer sends its message as a draft, clears the box, and takes a refused one back with its files', () => {
  localStorage.clear()
  const sent: ClientMessage[] = []
  render({}, (m) => sent.push(m))
  const area = () => container.querySelector('textarea')!
  type('my long message')
  expect(sent.find((m) => m.type === 'chat.send')).toMatchObject({ text: 'my long message', draft: true })
  expect(area().value).toBe('')
  // The core refused it: it's back, with its file.
  const file = { name: 'a.txt', mimeType: 'text/plain', base64: btoa('contents') }
  act(() => comeBack({ type: 'chat.refused', chatId: 'c1', text: 'my long message', attachments: [file], error: 'No engine' }, () => {}))
  expect(area().value).toBe('my long message')
  expect(container.querySelector('[aria-label="Attachments"]')!.textContent).toContain('a.txt')
  localStorage.clear()
})

test('waiting files show their sizes, their total, and inline warnings when large, and a big one sends by upload id', () => {
  localStorage.clear()
  const sent: ClientMessage[] = []
  const undone = {
    text: 'look at these',
    attachments: [
      { name: 'a.txt', mimeType: 'text/plain', base64: btoa('contents') },
      { name: 'clip.mov', mimeType: 'video/quicktime', uploadId: 'f'.repeat(32), size: 140_000_000 },
    ],
  }
  render({}, (m) => sent.push(m))
  act(() => comeBack({ type: 'chat.undone', chatId: 'c1', ...undone }, () => {}))
  const list = container.querySelector('[aria-label="Attachments"]')!
  const sizes = [...list.querySelectorAll('[data-size]')].map((e) => [e.textContent, e.className.includes('text-amber')])
  expect(sizes).toEqual([['8 B', false], ['140 MB', true]])
  expect(container.querySelector('[data-total]')!.textContent).toBe('2 files · 140 MB')
  const warnings = [...container.querySelectorAll('[role="status"]')].map((e) => e.textContent)
  expect(warnings).toEqual([
    'Large: clip.mov is 140 MB. An agent that reads it may use a lot of context.',
    'Large: 140 MB in all. Slow to send, and costly in context if agents read it all.',
  ])
  expect(container.querySelector('[role="status"]')!.className).toContain('text-amber')

  const area = container.querySelector('textarea')!
  act(() => area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(sent.find((m) => m.type === 'chat.send')).toMatchObject({
    attachments: [
      { name: 'a.txt', mimeType: 'text/plain', base64: btoa('contents') },
      { name: 'clip.mov', mimeType: 'video/quicktime', uploadId: 'f'.repeat(32), size: 140_000_000 },
    ],
  })
  localStorage.clear()
})

test('a forget card asks in its own words, lists what goes, and answers with Forget or Cancel', () => {
  const sent: ClientMessage[] = []
  const forget: Item = {
    kind: 'permission',
    requestId: 'f1',
    name: 'Forget 2 messages',
    toolKind: 'other',
    summary: 'You: PineLedger budget notes\nReply: Saved the notes.',
    input: { ids: [0, 1] },
    outcome: 'pending',
    buttons: { allow: 'Forget', deny: 'Cancel' },
  }
  render({ status: 'waiting', items: [USER, forget] }, (m) => sent.push(m))
  expect(container.textContent).toContain('Forget 2 messages?')
  expect(container.textContent).not.toContain('Allow Forget')
  expect(container.textContent).toContain('Reply: Saved the notes.')
  const labels = [...container.querySelectorAll('button')].map((b) => b.textContent)
  expect(labels).toEqual(expect.arrayContaining(['Forget', 'Cancel']))
  expect(labels).not.toContain('Approve')
  const cancel = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!
  act(() => cancel.click())
  expect(sent.at(-1)).toEqual({ type: 'permission.respond', chatId: 'c1', requestId: 'f1', allow: false })
  const yes = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Forget')!
  act(() => yes.click())
  expect(sent.at(-1)).toEqual({ type: 'permission.respond', chatId: 'c1', requestId: 'f1', allow: true })
})

test('the lost-connection pill sits in the chat’s own pane, so it’s centred over the chat, not the chat and a sidebar', () => {
  render({}, () => {}, { connected: false, lost: true, contextOpen: true })
  const anchor = container.querySelector('[data-overlay="lost-connection"]')!
  expect(anchor.textContent).toContain('Lost connection to Kothar')
  const pane = container.querySelector('[data-chat-pane]')!
  expect(anchor.parentElement).toBe(pane)
  expect(pane.querySelector('aside[aria-label="Right sidebar"]')).toBeNull()
  expect(container.querySelector('aside[aria-label="Right sidebar"]')).not.toBeNull()
  // Right before the header it floats under, and beside the transcript, which fades out under it (styles.css).
  expect(anchor.nextElementSibling!.matches('[data-chat-header]')).toBe(true)
  const fades = "[data-overlay='lost-connection'][data-shown] ~ [data-transcript-scroller]"
  expect(readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8')).toContain(`\n${fades} {`)
  expect(container.querySelector(fades)).not.toBeNull()
  render({}, () => {}, { contextOpen: true })
  expect(container.querySelector(fades)).toBeNull()
})

describe('Try again', () => {
  const at = '2026-11-28T10:00:00.000Z'
  const failedChat = (error: string, change: { errorKind?: TurnErrorKind; resetsAt?: string } = {}): Partial<ChatView> => {
    const entries: ChatEntry[] = [
      { at, type: 'user.message', text: 'Fix it' },
      { at, type: 'turn.started' },
      ...(change.resetsAt ? [{ at, type: 'limit.reached' as const, message: error, resetsAt: change.resetsAt }] : []),
      { at, type: 'turn.completed', error, ...(change.errorKind && { errorKind: change.errorKind }) },
    ]
    const end = entries.length - 1
    return {
      entries,
      items: [
        { kind: 'user', text: 'Fix it', entry: 0 },
        { kind: 'error', text: error, entry: end, ...(change.errorKind && { errorKind: change.errorKind }) },
      ],
    }
  }
  const button = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === name)

  test('one click sends the latest failed turn again, once, then the button goes', () => {
    const sent: ClientMessage[] = []
    render(failedChat('API Error: 529 Overloaded', { errorKind: 'overloaded' }), (m) => sent.push(m))
    expect(container.textContent).toContain('having trouble right now')
    act(() => button('Try again')!.click())
    expect(button('Try again')).toBeUndefined()
    act(() => button('Try again')?.click())
    expect(sent.filter((m) => m.type === 'chat.retry')).toEqual([{ type: 'chat.retry', chatId: 'c1', entry: 2 }])
  })

  test.each([
    ['network', 'fetch failed', 'Lost the connection to your AI.', 'Check your connection and try again.'],
    ['overloaded', '529 Overloaded', 'Your AI is having trouble right now.', 'Try again in a moment.'],
  ] as const)('a %s error says to try again only when nothing carries the turn on by itself', (errorKind, error, what, advice) => {
    const chat = failedChat(error, { errorKind })
    const red = () => container.querySelector('[data-item-kind="error"]')!.textContent
    render({ ...chat, status: 'waiting', waits: [{ extension: 'reconnect', text: 'Trying again in 40s', buttons: [{ id: 'now', label: 'Try now' }] }] })
    expect(red()).toContain(what)
    expect(red()).not.toMatch(/try again/i)
    // It gave up, or there was nothing to carry it on: the user's to do.
    render(chat)
    expect(red()).toContain(`${what} ${advice}`)
    // Carried on: the old error doesn't ask for it again.
    render({ entries: [...chat.entries!, { at, type: 'turn.started' }], items: chat.items!, status: 'running' })
    expect(red()).toContain(what)
    expect(red()).not.toMatch(/try again/i)
  })

  test('an engine too old for Kothar gives the command that updates it, with Try again', () => {
    const engines = [{ id: 'fake', enabled: true, installed: true, signedIn: true, update: 'fake update' }]
    const raw = "error: unknown option '--include-partial-messages'"
    render(failedChat(raw, { errorKind: 'other' }), () => {}, { engines })
    const error = container.querySelector('[data-item-kind="error"]')!
    expect(error.textContent).toContain('This engine may be too old for Kothar. Update it, then try again.')
    expect(error.querySelector('[data-install-command] code')!.textContent).toBe('fake update')
    expect(error.querySelector('details')!.textContent).toContain(raw)
    expect(button('Try again')).toBeDefined()
    // Any other error offers no update.
    render(failedChat('Something else broke', { errorKind: 'other' }), () => {}, { engines })
    expect(container.querySelector('[data-item-kind="error"] [data-install-command]')).toBeNull()
  })

  test('says Send again after a Stop', () => {
    render(failedChat('Interrupted', { errorKind: 'interrupted' }))
    expect(button('Send again')).toBeDefined()
    expect(button('Try again')).toBeUndefined()
  })

  test('shows only where it can work: not while busy, queued, disconnected or with the engine off, nor on an older error', () => {
    const chat = failedChat('fetch failed')
    render({ ...chat, status: 'running' })
    expect(button('Try again')).toBeUndefined()
    render({ ...chat, queue: [{ id: 'q', text: 'later' }] })
    expect(button('Try again')).toBeUndefined()
    render(chat, () => {}, { connected: false })
    expect(button('Try again')).toBeUndefined()
    render(chat, () => {}, { engines: [{ id: 'fake', enabled: false, installed: true, signedIn: true }] })
    expect(button('Try again')).toBeUndefined()
    const later: NonNullable<ChatView['entries']> = [...chat.entries!, { at, type: 'user.message', text: 'Next' }, { at, type: 'turn.completed' }]
    render({ entries: later, items: [...chat.items!, { kind: 'user', text: 'Next', entry: 3 }] })
    expect(button('Try again')).toBeUndefined()
    render(chat)
    expect(button('Try again')).toBeDefined()
  })

  test('a usage limit names when it resets, and offers Switch account when the engine has another', () => {
    const resetsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    const opened: (string | undefined)[] = []
    const account = (id: string) => ({ id, kind: 'login' }) as EngineAccounts['accounts'][number]
    const accounts: EngineAccounts = { engine: 'fake', active: 'a', apiKeys: false, accounts: [account('a'), account('b')] }
    render(failedChat('Out of usage', { errorKind: 'rate_limit', resetsAt }), () => {}, { accounts, openSettings: (p) => opened.push(p) })
    expect(container.textContent).toMatch(/reached your usage limit\. It resets (at|tomorrow at) /)
    act(() => button('Switch account')!.click())
    expect(opened).toEqual(['engines#accounts-fake'])
    render(failedChat('Out of usage', { errorKind: 'rate_limit', resetsAt }), () => {}, { accounts: { ...accounts, accounts: [account('a')] } })
    expect(button('Switch account')).toBeUndefined()
  })

  test('a usage limit offers Use a reset where the engine\'s maker has them, and only for a usage limit', () => {
    const resetsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    const limitResets = { url: 'https://claude.ai/settings/usage', name: 'Claude' }
    const engines = [{ id: 'fake', enabled: true, installed: true, signedIn: true, limitResets }]
    render(failedChat('Out of usage', { errorKind: 'rate_limit', resetsAt }), () => {}, { engines })
    expect(button('Use a reset')).toBeDefined()
    // Before the reset, Try again would only meet the limit again.
    expect(button('Try again')).toBeUndefined()
    render(failedChat('API Error: 529 Overloaded', { errorKind: 'overloaded' }), () => {}, { engines })
    expect(button('Use a reset')).toBeUndefined()
    render(failedChat('Out of usage', { errorKind: 'rate_limit', resetsAt }))
    expect(button('Use a reset')).toBeUndefined()
  })

  test('a usage limit with a known reset offers Try again once a limit reset was used for it', async () => {
    const resetsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    const limitResets = { url: 'https://claude.ai/settings/usage', name: 'Claude' }
    const engines = [{ id: 'fake', enabled: true, installed: true, signedIn: true, limitResets }]
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null)
    const dialogs = createRoot(document.body.appendChild(document.createElement('div')))
    act(() => dialogs.render(<LazyMotion features={domAnimation} strict><ConfirmDialog /></LazyMotion>))
    try {
      render(failedChat('Out of usage', { errorKind: 'rate_limit', resetsAt }), () => {}, { engines })
      expect(button('Try again')).toBeUndefined()
      act(() => button('Use a reset')!.click())
      const go = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Open usage page')!
      await act(async () => go.click())
      expect(opened).toHaveBeenCalledWith(limitResets.url, '_blank', 'noopener,noreferrer')
      expect(button('Try again')).toBeDefined()
    } finally {
      act(() => dialogs.unmount())
      opened.mockRestore()
    }
  })

  test('a usage limit with a known reset offers Try again only once it has reset, or after Switch account', () => {
    fakeClock({ now: Date.parse('2026-11-28T10:00:00.000Z'), toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      const resetsAt = '2026-11-28T10:00:05.000Z'
      const account = (id: string) => ({ id, kind: 'login' }) as EngineAccounts['accounts'][number]
      const accounts: EngineAccounts = { engine: 'fake', active: 'a', apiKeys: false, accounts: [account('a'), account('b')] }
      const chat = failedChat('Out of usage', { errorKind: 'rate_limit', resetsAt })
      render(chat, () => {}, { accounts })
      expect(container.textContent).toMatch(/reached your usage limit\. It resets at /)
      expect(button('Try again')).toBeUndefined()
      expect(button('Switch account')).toBeDefined()
      // The reset passes while the chat is open: Try again comes back by itself, and the words no longer name a time.
      act(() => void vi.advanceTimersByTime(5_000))
      expect(button('Try again')).toBeDefined()
      expect(container.textContent).toContain('reached your usage limit.')
      expect(container.textContent).not.toContain('Try again once')
      // Another failed turn, before its reset: Switch account brings Try again back, as the next account may work.
      const next = '2026-11-28T11:00:00.000Z'
      const again = failedChat('Out of usage', { errorKind: 'rate_limit', resetsAt: next })
      const entries = [...chat.entries!, ...again.entries!]
      render({ entries, items: [...chat.items!, ...again.items!.map((i) => ('entry' in i ? { ...i, entry: (i.entry ?? 0) + chat.entries!.length } : i))] }, () => {}, { accounts, openSettings: () => {} })
      expect(button('Try again')).toBeUndefined()
      act(() => button('Switch account')!.click())
      expect(button('Try again')).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  test('an expired login offers Sign in again for that account right in the chat, then just says Signed in!', () => {
    const sent: ClientMessage[] = []
    const expired = 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login`'
    const work = { id: 'work', kind: 'login', signedIn: false, expired: true } as const
    const accounts: EngineAccounts = { engine: 'fake', active: 'work', apiKeys: false, accounts: [{ id: 'default', kind: 'login' }, work] }
    const chat = failedChat(expired, { errorKind: 'auth' })
    render(chat, (m) => sent.push(m), { accounts })
    expect(container.textContent).toContain('AI needs you to sign in again')
    // The engine's own advice (a terminal command) stays folded under Details.
    expect(container.querySelector('.text-red')!.textContent).not.toContain('claude auth login')
    expect(button('Try again')).toBeUndefined()
    act(() => button('Sign in again')!.click())
    expect(sent.at(-1)).toEqual({ type: 'account.signInAgain', engine: 'fake', accountId: 'work' })

    render(chat, (m) => sent.push(m), { accounts: { ...accounts, login: { accountId: 'work', url: 'https://example.com/sign-in' } } })
    expect(container.querySelector('a[href="https://example.com/sign-in"]')).not.toBeNull()
    expect(button('Sign in again')).toBeUndefined()
    act(() => button('Cancel')!.click())
    expect(sent.at(-1)).toEqual({ type: 'account.cancelLogin', engine: 'fake' })

    // Signed in again: the note turns into a quiet Signed in!, with no Try again; the user writes again themselves.
    render(chat, () => {}, { accounts: { ...accounts, accounts: [accounts.accounts[0]!, { ...work, signedIn: true, expired: undefined }] } })
    expect(button('Sign in again')).toBeUndefined()
    expect(button('Try again')).toBeUndefined()
    expect(container.textContent).toContain('Signed in!')
    expect(container.textContent).not.toContain('Sign in again to keep going')
    expect(container.querySelector('.text-red')).toBeNull()
  })

  test('an API key that is refused keeps Try again, and never says Signed in!', () => {
    const key = { id: 'k', kind: 'apiKey', signedIn: true } as const
    render(failedChat('Invalid API key', { errorKind: 'auth' }), () => {}, { accounts: { engine: 'fake', active: 'k', apiKeys: true, accounts: [key] } })
    expect(container.textContent).not.toContain('Signed in!')
    expect(button('Try again')).toBeDefined()
  })

  test('no Sign in again for an API key, or another engine’s accounts', () => {
    const key = { id: 'k', kind: 'apiKey', signedIn: false } as const
    render(failedChat('Invalid API key', { errorKind: 'auth' }), () => {}, { accounts: { engine: 'fake', active: 'k', apiKeys: true, accounts: [key] } })
    expect(button('Sign in again')).toBeUndefined()
    const other: EngineAccounts = { engine: 'other', active: 'w', apiKeys: false, accounts: [{ id: 'w', kind: 'login', signedIn: false }] }
    render(failedChat('Invalid API key', { errorKind: 'auth' }), () => {}, { accounts: other })
    expect(button('Sign in again')).toBeUndefined()
  })

  test('the box says Send after this turn while a held chat waits, even on an engine that steers', () => {
    render({ status: 'waiting', items: [USER] }, () => {}, { steering: true })
    expect(container.querySelector('.shimmer')?.textContent).toContain('Enter sends it next')
    render({ status: 'waiting', steers: true, items: [USER] }, () => {}, { steering: true })
    expect(container.querySelector('.shimmer')?.textContent).toContain('Type to add something')
  })
})

describe('the usage meter in the top bar, beside the cost', () => {
  const hours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString()
  const withLimits = (limits?: AccountLimits): EngineAccounts => ({
    engine: 'fake',
    active: 'a',
    apiKeys: false,
    accounts: [{ id: 'a', kind: 'login', ...(limits && { limits }) }],
  })
  const meter = () => container.querySelector<HTMLButtonElement>('header [data-usage-meter]')

  test('shows nothing until an engine has said where the account stands', () => {
    render({ items: [USER] }, () => {}, { accounts: withLimits() })
    expect(meter()).toBeNull()
    render({ items: [USER] })
    expect(meter()).toBeNull()
  })

  test('a quiet ring for the current session while fine, even with a weekly limit more used, and a click opens Settings → Usage', () => {
    const opened: (string | undefined)[] = []
    const limits = { at: hours(0), windows: [{ kind: 'short' as const, usedFraction: 0.3, resetsAt: hours(2) }, { kind: 'weekly' as const, usedFraction: 0.6, resetsAt: hours(90) }] }
    render({ items: [USER] }, () => {}, { accounts: withLimits(limits), openSettings: (p) => opened.push(p) })
    expect(meter()!.dataset.usageMeter).toBe('fine')
    expect(meter()!.getAttribute('aria-label')).toMatch(/^Current session: 30% · resets\s/)
    // How much is used is beside the ring, not only in its hover (UI-15): the percent alone, never a token count.
    expect(meter()!.textContent).toBe('30%')
    expect(meter()!.querySelector('[data-usage-percent]')!.className).toContain('tabular-nums')
    // The app's accent focus ring, as every control; not a background wash with the outline taken away.
    expect(meter()!.className).not.toMatch(/outline-none|focus-visible:bg-/)
    expect(meter()!.querySelector('svg')!.getAttribute('class')).toContain('text-accent')
    // It's in the top bar only, not the message box, and stays at every width (the cost beside it hides when narrow).
    expect(container.querySelector('[data-composer-right] [data-usage-meter]')).toBeNull()
    expect(meter()!.className).not.toContain('hidden')
    act(() => meter()!.click())
    expect(opened).toEqual(['usage'])
  })

  test('the session close or reached turns it red and says when it resets, in words', () => {
    const close = { at: hours(0), windows: [{ kind: 'short' as const, status: 'warning' as const, resetsAt: hours(2) }] }
    render({ items: [USER] }, () => {}, { accounts: withLimits(close) })
    expect(meter()!.dataset.usageMeter).toBe('red')
    expect(meter()!.textContent).toMatch(/^Resets /)
    const reached = { at: hours(0), windows: [{ kind: 'short' as const, status: 'reached' as const, resetsAt: hours(2) }] }
    render({ items: [USER] }, () => {}, { accounts: withLimits(reached) })
    expect(meter()!.querySelector('svg')!.getAttribute('class')).toContain('text-red')
    expect(meter()!.getAttribute('aria-label')).toMatch(/^Current session: reached · resets\s/)
  })

  test("a weekly limit that's close turns the session's ring red, and the hover names it", async () => {
    const limits = { at: hours(0), windows: [{ kind: 'short' as const, usedFraction: 0.3, resetsAt: hours(2) }, { kind: 'weekly' as const, usedFraction: 0.86, resetsAt: hours(50) }] }
    render({ items: [USER] }, () => {}, { accounts: withLimits(limits) })
    expect(meter()!.dataset.usageMeter).toBe('red')
    // The percent beside the ring is the session's, in the quiet text colour: the red is the weekly limit's.
    expect(meter()!.textContent).toBe('30%')
    expect(meter()!.querySelector('[data-usage-percent]')!.className).not.toContain('text-red')
    expect(await hintOf(meter()!)).toMatch(/^Weekly, all models: 86% · resets\s/)
    act(() => meter()!.dispatchEvent(new MouseEvent('pointerleave', { bubbles: true })))
  })

  test('session 4% and week 92%: the session fills the ring and says 4%, in red for the week, which the hover names', async () => {
    const limits = { at: hours(0), windows: [{ kind: 'short' as const, usedFraction: 0.04, status: 'ok' as const, resetsAt: hours(4), at: hours(0) }, { kind: 'weekly' as const, usedFraction: 0.92, status: 'warning' as const, resetsAt: hours(86), at: hours(0) }] }
    render({ items: [USER] }, () => {}, { accounts: withLimits(limits) })
    expect(meter()!.dataset.usageMeter).toBe('red')
    expect(meter()!.textContent).toBe('4%')
    expect(await hintOf(meter()!)).toMatch(/^Weekly, all models: 92% · resets\s[^·]+$/)
    act(() => meter()!.dispatchEvent(new MouseEvent('pointerleave', { bubbles: true })))
  })

  test('a limit known only as close shows words, never a number', () => {
    const limits = { at: hours(0), windows: [{ kind: 'weekly' as const, status: 'warning' as const, resetsAt: hours(86), at: hours(-5) }] }
    render({ items: [USER] }, () => {}, { accounts: withLimits(limits) })
    expect(meter()!.querySelector('[data-usage-percent]')).toBeNull()
    expect(meter()!.getAttribute('aria-label')).toMatch(/^Weekly, all models: getting close · resets\s[^·]+ · updated\s5h\sago$/)
  })

  test("only the account the chat runs on now counts: another account's weekly warning never colours it", () => {
    const warned = { at: hours(0), windows: [{ kind: 'short' as const, usedFraction: 0.2, resetsAt: hours(2) }, { kind: 'weekly' as const, status: 'warning' as const, resetsAt: hours(50) }] }
    const fine = { at: hours(0), windows: [{ kind: 'short' as const, usedFraction: 0.4, resetsAt: hours(3) }, { kind: 'weekly' as const, usedFraction: 0.1, resetsAt: hours(80) }] }
    const two = (active: string): EngineAccounts => ({
      engine: 'fake',
      active,
      apiKeys: false,
      accounts: [{ id: 'a', kind: 'login', limits: warned }, { id: 'b', kind: 'login', limits: fine }],
    })
    render({ items: [USER] }, () => {}, { accounts: two('a') })
    expect(meter()!.dataset.usageMeter).toBe('red')
    render({ items: [USER] }, () => {}, { accounts: two('b') })
    expect(meter()!.dataset.usageMeter).toBe('fine')
    expect(meter()!.getAttribute('aria-label')).toMatch(/^Current session: 40% · /)
  })

  test('hovering the ring says how much of the session is used, in a tooltip, and the same to VoiceOver', async () => {
    const used = { at: hours(0), windows: [{ kind: 'short' as const, usedFraction: 0.62, resetsAt: hours(2) }] }
    render({ items: [USER] }, () => {}, { accounts: withLimits(used) })
    expect(meter()!.hasAttribute('data-hint')).toBe(true)
    expect(await hintOf(meter()!)).toMatch(/^Current session: 62% · resets\s/)
    expect(meter()!.getAttribute('aria-label')).toMatch(/^Current session: 62% · resets\s/)
    act(() => meter()!.dispatchEvent(new MouseEvent('pointerleave', { bubbles: true })))
    // Claude Code says only a status: a fine session has no percent to give, so the line just names it.
    const fine = { at: hours(0), windows: [{ kind: 'short' as const, status: 'ok' as const }] }
    render({ items: [USER] }, () => {}, { accounts: withLimits(fine) })
    expect(meter()!.getAttribute('aria-label')).toBe('Current session')
  })

  test("a limit whose reset has passed shows no meter, and another engine's accounts aren't used", () => {
    const past = { at: hours(-6), windows: [{ kind: 'short' as const, status: 'reached' as const, resetsAt: hours(-1) }] }
    render({ items: [USER] }, () => {}, { accounts: withLimits(past) })
    expect(meter()).toBeNull()
    const live = { at: hours(0), windows: [{ kind: 'short' as const, status: 'warning' as const, resetsAt: hours(2) }] }
    render({ items: [USER] }, () => {}, { accounts: { ...withLimits(live), engine: 'other' } })
    expect(meter()).toBeNull()
  })
})

describe('Shift+Tab in the message box always moves focus back', () => {
  const press = () => {
    const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    act(() => {
      const box = container.querySelector('textarea')!
      box.focus()
      box.dispatchEvent(event)
    })
    return event
  }
  const askAll = { allowAll: false, editAnywhere: false, autoRunCommands: false, autoNetworkCommands: false, autoEnvCommands: false, autoFetch: false, autoRead: false }

  test('shows the chat’s permission chip beside the model', () => {
    render(askAll)
    expect(container.querySelector('[data-composer-toolbar] [data-permission-chip]')!.textContent).toBe('Always ask')
  })

  test('in an empty box, three presses switch nothing and leave the key to the browser each time', () => {
    const sent: ClientMessage[] = []
    render({ ...askAll, profile: 'allow-all', allowAll: true }, (m) => sent.push(m))
    for (let i = 0; i < 3; i++) expect(press().defaultPrevented).toBe(false)
    expect(sent.filter((m) => m.type === 'chat.setProfile')).toEqual([])
  })

  test('still outdents a list line', () => {
    const sent: ClientMessage[] = []
    render({ ...askAll, draft: '' }, (m) => sent.push(m))
    const box = container.querySelector('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, '- one\n  - two')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    box.setSelectionRange(box.value.length, box.value.length)
    press()
    expect(sent.filter((m) => m.type === 'chat.setProfile')).toEqual([])
    expect(box.value).toBe('- one\n- two')
  })
})

describe('the message box when the connection to Kothar drops or a turn waits for the network', () => {
  const box = () => container.querySelector('textarea')!
  const RECONNECT_WAIT = {
    extension: 'reconnect',
    text: 'You’re offline. Carries on when you’re back (gives up at 6:30 PM)',
    buttons: [{ id: 'now', label: 'Try now', primary: true }],
  }

  test('lost Kothar: the box stays typeable and keeps the draft, says it sends once back, and nothing claims to work', async () => {
    const sent: ClientMessage[] = []
    render({ status: 'running', items: [USER], draft: 'Halfway through' }, (m) => sent.push(m), {
      connected: false,
      connectivity: { offline: true, reason: 'errors' },
    })
    expect(box().disabled).toBe(false)
    expect(box().placeholder).toBe(RECONNECTING_PLACEHOLDER)
    expect(container.querySelector('.shimmer')).toBeNull()
    expect(container.textContent).not.toContain('Working…')
    // The internet is fine; only Kothar is gone, and the top banner says that.
    expect(container.textContent).not.toContain("Can't reach the internet")
    // The streaming caret stops (styles.css keys it off this).
    expect(container.querySelector('[role="feed"]')!.hasAttribute('data-disconnected')).toBe(true)
    type('Keep this for later')
    expect(sent.filter((m) => m.type === 'chat.send')).toEqual([])
    expect(box().value).toBe('Keep this for later')
    render({ status: 'running', items: [USER], draft: 'Halfway through' }, (m) => sent.push(m))
    expect(container.querySelector('[role="feed"]')!.hasAttribute('data-disconnected')).toBe(false)
  })

  test('waiting out a network error says so, in one line, and never asks for an approval or badges the Inbox', () => {
    const chat = { status: 'waiting' as const, items: [USER, REPLY], waits: [RECONNECT_WAIT] }
    render(chat, () => {}, { connectivity: { offline: true, reason: 'errors' } })
    // An empty box: the turn still counts as working, so the words ride the shimmer (aria-placeholder), not the
    // placeholder. This passed before only because an earlier test's draft was still in the box.
    expect(box().getAttribute('aria-placeholder')).toBe('Waiting for the connection… Enter sends it now')
    expect(container.textContent).not.toContain('approval')
    expect(container.textContent).not.toContain("Can't reach the internet")
    expect(container.querySelectorAll('[aria-label="Waiting for you"] li')).toHaveLength(1)
    expect(inboxEntries([viewOf(chat)])).toEqual([])
    // Another extension's wait still asks the user, and still reaches the Inbox.
    const other = { ...chat, waits: [{ ...RECONNECT_WAIT, extension: 'review', text: 'Review the change' }] }
    render(other)
    expect(box().placeholder).toBe(WAITS_ON_YOU_WORDS.placeholder)
    expect(inboxEntries([viewOf(other)])).toHaveLength(1)
  })

  test('/usage scrolls its card into view above the box, instead of waiting for a message that never comes', async () => {
    render({ items: [USER, REPLY] }, () => {}, { engines: [{ id: 'fake', enabled: true, installed: true, signedIn: true, usageCommand: true }] })
    await layoutChanged()
    expect(list().scrollTop).toBe(bottom())
    type('/usage')
    // The `/` picker took the first Enter; the second sends.
    act(() => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    page.scrollHeight += 300
    render({ items: [USER, REPLY, { kind: 'usage', engine: 'fake', checking: true }] }, () => {}, {
      engines: [{ id: 'fake', enabled: true, installed: true, signedIn: true, usageCommand: true }],
    })
    await layoutChanged()
    expect(list().scrollTop).toBe(bottom())
  })
})

describe('the Switch permissions key switches Always ask and Read only, and says so', () => {
  const askAll = { allowAll: false, editAnywhere: false, autoRunCommands: false, autoNetworkCommands: false, autoEnvCommands: false, autoFetch: false, autoRead: false }
  const switchKey = () => {
    const keys = parseBinding(bindings().switchPermissions!)!
    const event = new KeyboardEvent('keydown', {
      key: keys.key.toLowerCase(),
      code: `Key${keys.key}`,
      shiftKey: keys.mods.has('Shift'),
      altKey: keys.mods.has('Alt'),
      ...(isMac() ? { metaKey: keys.mods.has('Mod') } : { ctrlKey: keys.mods.has('Mod') }),
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      container.querySelector('textarea')!.focus()
      container.querySelector('textarea')!.dispatchEvent(event)
    })
    return event
  }

  test('it has keys of its own out of the box, never Shift+Tab', () => {
    const keys = bindings().switchPermissions
    expect(keys).toBeTruthy()
    expect(keys).not.toMatch(/Tab/)
  })

  test('switches with text in the box too, and a toast names the new profile and the old, with Undo', () => {
    const sent: ClientMessage[] = []
    const toasts: ToastRequest[] = []
    setToastSink((toast) => toasts.push(toast))
    localStorage.clear()
    try {
      render({ ...askAll, profile: 'allow-all', allowAll: true, draft: 'half a thought' }, (m) => sent.push(m))
      expect(switchKey().defaultPrevented).toBe(true)
      expect(sent.filter((m) => m.type === 'chat.setProfile')).toEqual([{ type: 'chat.setProfile', chatId: 'c1', profile: 'always-ask' }])
      expect(toasts).toHaveLength(1)
      expect(toasts[0]!.message).toBe('Permissions in this chat: Always ask (was Allow all), from the next message')
      toasts[0]!.action!.run()
      expect(sent.at(-1)).toEqual({ type: 'chat.setProfile', chatId: 'c1', profile: 'allow-all' })
      sent.length = 0
      render(askAll, (m) => sent.push(m))
      switchKey()
      expect(sent.filter((m) => m.type === 'chat.setProfile')).toEqual([{ type: 'chat.setProfile', chatId: 'c1', profile: 'read-only' }])
    } finally {
      setToastSink()
    }
  })
})

test.each([
  [undefined, 'reported'],
  ['claude exited with code 1', 'failed'],
  ['Interrupted', 'stopped'],
  [`${CUT_OFF_BY_RESTART_START} Its chat is kept.`, 'stopped'],
])("a subagent's card whose turn ended with %j is headed %s", (error, how) => {
  const item = { kind: 'report', chatId: 's1', name: 'Docs', text: 'Half done', ...(error && { error }) } as Item
  render({ items: [USER, item] })
  expect(container.querySelector('[data-report-heading]')!.textContent).toBe(`Subagent Docs · ${how}`)
})
