// @vitest-environment jsdom
// The message box's helpers: ↑/↓ through the messages sent in the chat, a very large paste as a file, and ⌘S's stash.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Composer } from './chat/composer.tsx'
import { historyStep, sentMessages } from './chat/message-history.ts'
import type { ChatView, Item, modelMenu } from './state.ts'
import type { Pending } from './chat/attachments.tsx'
import { BIG_PASTE_CHARS, BIG_PASTE_LINES, isBigPaste, pasteName } from './chat/big-paste.ts'
import { isMac, shortcutActions } from './shortcuts.ts'
import { saveDraftQuotes, stashedCount, stashInOpenBox } from './drafts.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const MENU = { value: undefined, choices: [], levels: [], thinking: undefined, runnable: true } as unknown as ReturnType<typeof modelMenu>
const chat = (items: Item[] = []): ChatView =>
  ({ id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle', items, draft: '', queue: [] }) as unknown as ChatView

// The files in the box, as chat.tsx keeps them: attach adds, unattach removes, and each change draws the box again.
let files: Pending[] = []
let attached: File[] = []

function renderComposer(items: Item[] = []) {
  const submit = vi.fn((_text: string, _steer?: boolean) => true)
  files = []
  attached = []
  const draw = () =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Composer
              chat={chat(items)}
              connected
              pending={files}
              unattach={(removed) => {
                files = files.filter((p) => !removed.includes(p))
                draw()
              }}
              attach={async (added) => {
                attached.push(...added)
                files = [...files, ...added.map((f, i) => ({ id: `${files.length + i}`, name: f.name, mimeType: f.type, size: f.size, base64: '' }))]
                draw()
              }}
              canSend
              canQueue={false}
              canChange
              steers={false}
              questionWaits={false}
              menu={MENU}
              setModel={() => {}}
              stop={() => {}}
              submit={submit}
              interrupt={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    )
  act(draw)
  return { submit }
}

const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!
function type(text: string, caret = text.length) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box().setSelectionRange(caret, caret)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (key: string, more: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })
  act(() => {
    box().dispatchEvent(event)
  })
  return event
}
const caretAt = (at: number) => act(() => box().setSelectionRange(at, at))
const quoteCards = () => [...container.querySelectorAll('[data-quote-card]:not([data-leaving])')].map((c) => c.textContent)

const SENT: Item[] = [
  { kind: 'user', text: 'first' },
  { kind: 'note', text: 'ok' },
  { kind: 'user', text: 'second\nwith two lines' },
  { kind: 'user', text: 'second\nwith two lines' },
  { kind: 'user', text: '   ' },
  { kind: 'user', text: 'third' },
]

test('sentMessages keeps what the user sent, oldest first, without blanks or back-to-back repeats', () => {
  expect(sentMessages(SENT)).toEqual(['first', 'second\nwith two lines', 'third'])
})

test('historyStep goes back from the newest, stops at the oldest and comes forward to the draft', () => {
  expect(historyStep(3, undefined, -1)).toBe(2)
  expect(historyStep(3, undefined, 1)).toBeUndefined()
  expect(historyStep(3, 0, -1)).toBe(0)
  expect(historyStep(3, 1, 1)).toBe(2)
  expect(historyStep(3, 2, 1)).toBe('draft')
  expect(historyStep(0, undefined, -1)).toBeUndefined()
})

test('↑ in an empty box brings back earlier messages, and ↓ steps forward to the empty box', () => {
  renderComposer(SENT)
  expect(press('ArrowUp').defaultPrevented).toBe(true)
  expect(box().value).toBe('third')
  expect(box().selectionStart).toBe(0)
  press('ArrowUp')
  expect(box().value).toBe('second\nwith two lines')
  press('ArrowUp')
  expect(box().value).toBe('first')
  // At the oldest, ↑ stays there.
  press('ArrowUp')
  expect(box().value).toBe('first')
  // ↓ needs the caret at the end; at the start it moves the caret as usual.
  expect(press('ArrowDown').defaultPrevented).toBe(false)
  expect(box().value).toBe('first')
  caretAt(box().value.length)
  press('ArrowDown')
  expect(box().value).toBe('second\nwith two lines')
  caretAt(box().value.length)
  press('ArrowDown')
  caretAt(box().value.length)
  press('ArrowDown')
  expect(box().value).toBe('')
})

test('↑ with something typed, or anywhere but the start, moves the caret and never replaces the draft', () => {
  renderComposer(SENT)
  type('my draft\nsecond line')
  expect(press('ArrowUp').defaultPrevented).toBe(false)
  caretAt(0)
  expect(press('ArrowUp').defaultPrevented).toBe(false)
  expect(box().value).toBe('my draft\nsecond line')
})

test('↑ with a modifier is left alone, and a chat with nothing sent leaves ↑ to the caret', () => {
  renderComposer(SENT)
  expect(press('ArrowUp', { metaKey: true }).defaultPrevented).toBe(false)
  expect(press('ArrowUp', { altKey: true }).defaultPrevented).toBe(false)
  expect(box().value).toBe('')
  renderComposer([])
  expect(press('ArrowUp').defaultPrevented).toBe(false)
})

test('editing a past message keeps the edit: ↓ no longer steps, and Enter sends the edited text', () => {
  const { submit } = renderComposer(SENT)
  press('ArrowUp')
  type('third, edited')
  expect(press('ArrowDown').defaultPrevented).toBe(false)
  expect(box().value).toBe('third, edited')
  press('Enter')
  expect(submit).toHaveBeenCalledWith('third, edited', false)
})

test('a past message with quotes comes back with its quotes as cards, and ↓ brings back the draft quotes', () => {
  renderComposer([{ kind: 'user', text: '> quoted bit\n\nmy reply' }])
  press('ArrowUp')
  expect(box().value).toBe('my reply')
  expect(quoteCards()).toHaveLength(1)
  caretAt(box().value.length)
  press('ArrowDown')
  expect(box().value).toBe('')
  expect(quoteCards()).toHaveLength(0)
})

/** Pastes text into the box as the browser would: a paste event carrying it, which the box may take over. */
function paste(text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.assign(event, { clipboardData: { types: ['text/plain'], files: [], getData: (type: string) => (type === 'text/plain' ? text : '') } })
  act(() => {
    box().dispatchEvent(event)
  })
  return event
}
const undo = () => press('z', { code: 'KeyZ', ...(isMac() ? { metaKey: true } : { ctrlKey: true }) })
const pasteNote = () => container.querySelector('[data-big-paste]')

test('isBigPaste: long text or many lines; pasteName counts up past names in the box', () => {
  expect(isBigPaste('x'.repeat(BIG_PASTE_CHARS))).toBe(false)
  expect(isBigPaste('x'.repeat(BIG_PASTE_CHARS + 1))).toBe(true)
  expect(isBigPaste('a\n'.repeat(BIG_PASTE_LINES - 1))).toBe(false)
  expect(isBigPaste('a\n'.repeat(BIG_PASTE_LINES))).toBe(true)
  expect(pasteName([])).toBe('Pasted text.txt')
  expect(pasteName(['Pasted text.txt', 'notes.md'])).toBe('Pasted text 2.txt')
})

test('a short paste goes in the box as usual', () => {
  renderComposer()
  expect(paste('a few words').defaultPrevented).toBe(false)
  expect(attached).toEqual([])
})

test('a very large paste becomes an attached text file, and the box stays as it was', async () => {
  renderComposer()
  type('see this log: ')
  const log = 'line of the log\n'.repeat(2_000)
  expect(paste(log).defaultPrevented).toBe(true)
  expect(box().value).toBe('see this log: ')
  expect(attached.map((f) => [f.name, f.type])).toEqual([['Pasted text.txt', 'text/plain']])
  expect(await attached[0]!.text()).toBe(log)
  expect(files.map((f) => f.name)).toEqual(['Pasted text.txt'])
  expect(pasteNote()?.textContent).toMatch(/Pasted as a file/)
})

test('⌘Z right after a large paste takes the file back and puts the text in the box where it was pasted', () => {
  renderComposer()
  type('before  after', 7)
  const log = 'x'.repeat(BIG_PASTE_CHARS + 10)
  paste(log)
  expect(undo().defaultPrevented).toBe(true)
  expect(files).toEqual([])
  expect(box().value).toBe(`before ${log} after`)
  expect(pasteNote()).toBeNull()
  // A second ⌘Z is the browser's own undo again.
  expect(undo().defaultPrevented).toBe(false)
})

test('once the box changes after a large paste, ⌘Z is the usual undo and the file stays', () => {
  renderComposer()
  paste('y'.repeat(BIG_PASTE_CHARS + 1))
  type('and a note')
  expect(pasteNote()).toBeNull()
  expect(undo().defaultPrevented).toBe(false)
  expect(files.map((f) => f.name)).toEqual(['Pasted text.txt'])
})

const stashKeys = () => {
  act(() => box().focus())
  return press('s', { code: 'KeyS', ...(isMac() ? { metaKey: true } : { ctrlKey: true }) })
}
const stashButton = () => container.querySelector<HTMLButtonElement>('[data-stashed]')

test('⌘S is a remappable shortcut', () => {
  expect(shortcutActions().find((a) => a.id === 'stashDraft')?.defaultKeys).toBe('Mod+S')
})

test('⌘S sets the draft and its quotes aside and empties the box; ⌘S on the empty box brings them back', () => {
  saveDraftQuotes('c1', [{ text: 'a quoted line' }])
  renderComposer()
  type('half a thought')
  expect(stashKeys().defaultPrevented).toBe(true)
  expect(box().value).toBe('')
  expect(quoteCards()).toHaveLength(0)
  expect(stashedCount('c1')).toBe(1)
  expect(stashButton()?.textContent).toBe('Set aside')
  stashKeys()
  expect(box().value).toBe('half a thought')
  expect(box().selectionStart).toBe('half a thought'.length)
  expect(quoteCards()).toHaveLength(1)
  expect(stashedCount('c1')).toBe(0)
  expect(stashButton()).toBeNull()
})

test('several stashes come back newest first, and the button brings one back too', () => {
  renderComposer()
  type('first draft')
  stashKeys()
  type('second draft')
  stashKeys()
  expect(stashButton()?.textContent).toBe('2 set aside')
  act(() => stashButton()!.click())
  expect(box().value).toBe('second draft')
  // With text in the box the button steps aside, so it never swaps a draft away unseen.
  expect(stashButton()).toBeNull()
  type('')
  stashKeys()
  expect(box().value).toBe('first draft')
})

test('stashes are kept per chat across a remount, and ⌘S on an empty box with none does nothing', () => {
  renderComposer()
  expect(stashKeys().defaultPrevented).toBe(true)
  expect(box().value).toBe('')
  type('keep me')
  stashKeys()
  act(() => root.unmount())
  root = createRoot(container)
  renderComposer()
  expect(stashButton()?.textContent).toBe('Set aside')
  stashKeys()
  expect(box().value).toBe('keep me')
})

test('⌘S typed in another field leaves the draft alone; the palette command still runs it', () => {
  renderComposer()
  type('my draft')
  const other = document.body.appendChild(document.createElement('input'))
  act(() => other.focus())
  act(() => {
    other.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', bubbles: true, cancelable: true, ...(isMac() ? { metaKey: true } : { ctrlKey: true }) }))
  })
  expect(box().value).toBe('my draft')
  act(() => stashInOpenBox())
  expect(box().value).toBe('')
  expect(stashedCount('c1')).toBe(1)
  other.remove()
})
