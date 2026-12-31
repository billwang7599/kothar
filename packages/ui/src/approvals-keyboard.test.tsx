// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

// What the transcript's view owner was asked to bring into view (chat/view-owner.ts): a card in the transcript moves
// the view through it, not by the browser's scrollIntoView.
const shown = vi.hoisted(() => [] as { target: HTMLElement; smooth: boolean }[])
vi.mock('./chat/view-owner.ts', async (original) => {
  const mod = await original<typeof import('./chat/view-owner.ts')>()
  return {
    ...mod,
    showNearest: (target: HTMLElement, smooth = false) => {
      shown.push({ target, smooth })
      return mod.showNearest(target, smooth)
    },
  }
})
import { Chat } from './chat.tsx'
import { askReason, askText, askWords, waitingCardKeys } from './chat/waiting-card.ts'
import { BUILT_IN_PROFILES } from '@kothar/core/shared'
import { inboxShown, showInbox } from './inbox-shown.ts'
import { isMac, reloadShortcuts, useShortcuts } from './shortcuts.ts'
import type { ChatView, Item, Permission } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

// In a chat, not on the Inbox, where a window opens.
beforeEach(() => showInbox(false))
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  shown.length = 0
  HTMLElement.prototype.scrollTo = vi.fn()
  HTMLElement.prototype.scrollIntoView = vi.fn()
  localStorage.clear()
  reloadShortcuts()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => showInbox(false))
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

let n = 0
const ask = (more: Partial<Permission> = {}): Permission => ({
  requestId: `r${++n}`,
  name: 'Bash',
  toolKind: 'shell',
  summary: 'git push origin image-cache',
  command: 'git push origin image-cache',
  input: { command: 'git push origin image-cache' },
  outcome: 'pending',
  ...more,
})
const USER: Item = { kind: 'user', text: 'Add the image cache' }
const ALWAYS_ASK = BUILT_IN_PROFILES.find((p) => p.id === 'always-ask')!.switches
const chatOf = (id: string, status: ChatView['status'], items: Item[], more: Partial<ChatView> = {}): ChatView => ({
  id,
  name: id,
  folders: [`/code/${id}`],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status,
  items,
  draft: '',
  queue: [],
  ...more,
})

function Keys({ covered, chats }: { covered: boolean; chats: ChatView[] }) {
  useShortcuts(waitingCardKeys(covered, chats))
  return null
}

function render(chat: ChatView, { chats = [chat], covered = false }: { chats?: ChatView[]; covered?: boolean } = {}) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Keys covered={covered} chats={chats} />
            <Chat
              chat={chat}
              chats={chats}
              engines={[{ id: 'fake', enabled: true, installed: true, signedIn: true }]}
              connected
              send={() => {}}
              openSettings={() => {}}
              sidebarOpen
              toggleSidebar={() => {}}
              contextOpen={false}
              contextOverlay={false}
              toggleContext={() => {}}
              columnPx={720}
              notify={() => {}}
              workFolder={{ defaultPath: '/work', canSandbox: true }}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const pressKey = (target: Element = document.body) =>
  act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ...(isMac() ? { metaKey: true } : { ctrlKey: true }), shiftKey: true, bubbles: true, cancelable: true })))
const focused = () => document.activeElement?.textContent
const said = () => container.querySelector('[data-ask-announcement]')!.textContent
const box = () => container.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!

test('the key focuses the open chat’s waiting card on its primary button, and scrolls it into view', () => {
  render(chatOf('storefront', 'waiting', [USER, { kind: 'permission', ...ask() }]))
  pressKey(box())
  expect(focused()).toBe('Approve')
  expect(document.activeElement?.closest('[data-chat-pane]')).not.toBeNull()
  expect(shown.map((s) => s.target.closest('[data-transcript-scroller]'))).toContainEqual(expect.any(HTMLElement))
  expect(shown.at(-1)!.target.contains(document.activeElement)).toBe(true)
})

test('on a red ask the key lands on the safe button', () => {
  render(chatOf('notes', 'waiting', [USER, { kind: 'permission', ...ask({ name: 'Forget 6 messages', toolKind: 'mcp', buttons: { allow: 'Forget', deny: 'Cancel', danger: true } }) }]))
  pressKey()
  expect(focused()).toBe('Cancel')
})

test('on a question the key lands on the first choice until one is picked', () => {
  const question: Item = { kind: 'question', requestId: 'q1', outcome: 'pending', questions: [{ header: 'Range', question: 'Which releases?', multiSelect: false, options: [{ label: 'Since 2.0', description: '' }, { label: 'Latest only', description: '' }] }] }
  render(chatOf('docs-site', 'waiting', [USER, question]))
  pressKey()
  expect(document.activeElement?.getAttribute('data-label')).toBe('Since 2.0')
})

test('with nothing waiting here but something elsewhere it opens the Inbox; with nothing anywhere it does nothing', () => {
  const here = chatOf('docs-site', 'idle', [USER])
  const elsewhere = chatOf('storefront', 'waiting', [USER, { kind: 'permission', ...ask() }])
  render(here, { chats: [here, elsewhere] })
  pressKey()
  expect(inboxShown()).toBe(true)
  act(() => showInbox(false))
  render(here, { chats: [here] })
  const before = document.activeElement
  pressKey()
  expect(inboxShown()).toBe(false)
  expect(document.activeElement).toBe(before)
})

test('the key is off while Settings covers the chat', () => {
  render(chatOf('storefront', 'waiting', [USER, { kind: 'permission', ...ask() }]), { covered: true })
  pressKey()
  expect(focused()).not.toBe('Approve')
})

test('the live region speaks once per new request, and not again on re-render', () => {
  const first = ask()
  const chat = chatOf('storefront', 'running', [USER])
  render(chat)
  expect(said()).toBe('')
  render({ ...chat, status: 'waiting', items: [USER, { kind: 'permission', ...first }] })
  expect(said()).toBe('Approval needed: Run git push origin image-cache in storefront')
  const node = container.querySelector('[data-ask-announcement] span')
  render({ ...chat, status: 'waiting', items: [USER, { kind: 'permission', ...first }], draft: '' })
  render({ ...chat, status: 'waiting', items: [USER, { kind: 'permission', ...first }, { kind: 'text', text: 'Waiting.' }] })
  expect(container.querySelector('[data-ask-announcement] span')).toBe(node)
  render({ ...chat, status: 'running', items: [USER, { kind: 'permission', ...first, outcome: 'allowed' }] })
  expect(container.querySelector('[data-ask-announcement] span')).toBe(node)
  const question: Item = { kind: 'question', requestId: 'q-live', outcome: 'pending', questions: [{ header: 'Range', question: 'Which releases?', multiSelect: false, options: [] }] }
  render({ ...chat, status: 'waiting', items: [USER, question] })
  expect(said()).toBe('Question: Which releases?')
})

test('the card is a group named by its lead line; “Only this once” is Approve’s description, not a line', () => {
  render(chatOf('storefront', 'waiting', [USER, { kind: 'permission', ...ask() }]))
  const card = container.querySelector('[data-waiting-card]')!
  expect(card.getAttribute('role')).toBe('group')
  const lead = document.getElementById(card.getAttribute('aria-labelledby')!)!
  expect(lead.textContent).toBe('Run git push origin image-cache in storefront')
  const approve = [...card.querySelectorAll('button')].find((b) => b.textContent === 'Approve')!
  const once = document.getElementById(approve.getAttribute('aria-describedby')!)!
  expect(once.textContent).toBe('Only this once')
  expect(once.hidden).toBe(true)
  // Without the window's permissions (no provider here) it can't tell why, so it says nothing.
  expect(card.textContent).not.toContain('Kothar asks')
})

test('an edit inside the space never says “outside”, and its path isn’t boxed a second time', () => {
  const path = '/code/storefront/src/schedule.ts'
  render(chatOf('storefront', 'waiting', [USER, { kind: 'permission', ...ask({ name: 'Edit', toolKind: 'edit', summary: path, path, input: { file_path: path } }) }]))
  const card = container.querySelector('[data-waiting-card]')!
  expect(card.textContent).not.toContain('outside')
  expect(card.querySelector('code')!.textContent).toBe('src/schedule.ts')
  // The only other place the path shows is the full input, one step away.
  expect([...card.querySelectorAll('pre')].filter((pre) => !pre.closest('details'))).toHaveLength(0)
})

test('the lead line for a command, an edit, a fetch and an own-words ask', () => {
  const chat = chatOf('billing-api', 'waiting', [])
  expect(askText(askWords(ask(), chat))).toBe('Run git push origin image-cache in billing-api')
  const edit = askWords(ask({ name: 'Edit', toolKind: 'edit', summary: '/code/billing-api/templates/invoice.html', path: '/code/billing-api/templates/invoice.html' }), chat)
  // Its path from the folder it's in, so which file it is shows on the card itself.
  expect(askText(edit)).toBe('Edit templates/invoice.html in billing-api')
  expect(askText(askWords(ask({ name: 'Edit', toolKind: 'edit', summary: 'src/a.ts', path: './src/a.ts' }), chat))).toBe('Edit src/a.ts in billing-api')
  // Outside the folders, the whole path.
  expect(askText(askWords(ask({ name: 'Edit', toolKind: 'edit', summary: '/etc/hosts', path: '/etc/hosts' }), chat))).toBe("Edit /etc/hosts outside this space's folders")
  const fetch = askWords(ask({ name: 'WebFetch', toolKind: 'fetch', summary: 'https://docs.stripe.com/refunds', command: undefined }), chat)
  expect(askText(fetch)).toBe('Fetch https://docs.stripe.com/refunds')
  expect(askWords(ask({ name: 'mcp__github__get_pull_request', toolKind: 'mcp' }), chat).what).toBe('Use Get pull request')
  const own = askWords(ask({ name: 'Forget 6 messages', buttons: { allow: 'Forget', deny: 'Cancel', danger: true } }), chat)
  expect(own).toEqual({ what: 'Forget 6 messages?' })
})

test('the reason line says only what the chat’s permissions and the path really say', () => {
  const space = chatOf('billing-api', 'waiting', [])
  const workFolder = { defaultPath: '/w', canSandbox: true }
  const SHIELD = ' Change this with the shield below.'
  const view = (more: Partial<ChatView> = {}, settings = {}) => ({ chats: [{ ...space, ...more }], workFolder: { ...workFolder, ...settings } })
  const reason = (p: Partial<Permission>, more: Partial<ChatView> = {}, settings = {}) => askReason(ask(p), { ...space, ...more }, view(more, settings))
  const inside = { name: 'Edit', toolKind: 'edit' as const, summary: '/code/billing-api/src/a.ts', path: '/code/billing-api/src/a.ts' }
  // An edit inside the space's folders: never "outside", and nothing to say for sure.
  expect(reason(inside)).toBeUndefined()
  expect(reason(inside, { profile: 'always-ask' })).toBeUndefined()
  expect(askReason(ask(inside), space, undefined)).toBeUndefined()
  expect(reason({ name: 'Edit', toolKind: 'edit', summary: '/etc/hosts', path: '/etc/hosts' })).toBe("Kothar asks before editing files outside this space's folders.")
  // Commands: with commands free, it's this command.
  expect(reason({}, { profile: 'always-ask', ...ALWAYS_ASK })).toBe(`Kothar asks before running commands.${SHIELD}`)
  expect(reason({}, { autoRunCommands: false })).toBe(`Kothar asks before running commands.${SHIELD}`)
  expect(reason({})).toBe('Kothar asks before running commands like this one.')
  expect(reason({}, {}, { editAnywhere: true })).toBe('Commands here can change files anywhere, so Kothar asks first.')
  // Reads: free by default, so a read that asks says nothing; with reads in the space only, one outside says so.
  const read = { name: 'Read', toolKind: 'read' as const, summary: '/etc/hosts', path: '/etc/hosts' }
  expect(reason(read)).toBeUndefined()
  expect(reason(read, { autoRead: false, autoReadInSpace: true })).toBe(`Kothar asks before reading files outside this space's folders.${SHIELD}`)
  expect(reason({ ...read, ...inside, name: 'Read', toolKind: 'read' }, { autoRead: false, autoReadInSpace: true })).toBeUndefined()
  expect(reason(read, { profile: 'always-ask', ...ALWAYS_ASK })).toBe(`Kothar asks before reading files.${SHIELD}`)
  // Web pages and MCP tools ask only with their switch off.
  const fetch = { name: 'WebFetch', toolKind: 'fetch' as const, summary: 'https://example.com' }
  expect(reason(fetch)).toBeUndefined()
  expect(reason(fetch, { autoFetch: false })).toBe(`Kothar asks before opening web pages.${SHIELD}`)
  expect(reason({ name: 'mcp__github__get', toolKind: 'mcp' })).toBe(`Kothar asks before using MCP servers.${SHIELD}`)
  expect(reason({ name: 'mcp__github__get', toolKind: 'mcp' }, { autoMcp: true })).toBeUndefined()
  // Away from the chat (the Inbox) there's no shield below: it says whose.
  const always = { ...space, profile: 'always-ask', ...ALWAYS_ASK }
  expect(askReason(ask(), always, { chats: [always], workFolder }, true)).toBe("Kothar asks before running commands. Change this with the shield in the chat's message box.")
  // Settings' own switches count under the chat's.
  expect(reason(fetch, {}, { autoFetch: false })).toBe(`Kothar asks before opening web pages.${SHIELD}`)
})

test('an own-words ask has no “Only this once”', () => {
  render(chatOf('notes', 'waiting', [USER, { kind: 'permission', ...ask({ name: 'Forget 6 messages', toolKind: 'mcp', buttons: { allow: 'Forget', deny: 'Cancel', danger: true } }) }]))
  expect(container.textContent).not.toContain('Only this once')
})

test('Shift+Tab from the message box goes to the card first, but leaves a list line’s Shift+Tab to the box', () => {
  render(chatOf('storefront', 'waiting', [USER, { kind: 'permission', ...ask() }], { status: 'waiting' }))
  const textarea = box()
  textarea.focus()
  const shiftTab = () => {
    const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    act(() => void textarea.dispatchEvent(event))
    return event
  }
  expect(shiftTab().defaultPrevented).toBe(true)
  expect(focused()).toBe('Approve')
})

test('the live region says a turn it saw running has ended, once, and nothing for one that ended before', () => {
  // A chat id no other test here runs: which chats were seen running lasts for the whole file (turn-announcement.ts),
  // so a shared id would make "nothing for one that ended before" depend on the order the tests run in.
  const chat = chatOf('changelog', 'idle', [USER, { kind: 'text', text: 'Done before this window opened.' }])
  render(chat)
  expect(said()).toBe('')
  // The streamed words are never spoken as they arrive; the end is, once.
  render({ ...chat, status: 'running', items: [...chat.items, USER, { kind: 'text', text: 'Working on it' }] })
  expect(said()).toBe('')
  const ended = { ...chat, status: 'idle' as const, items: [...chat.items, USER, { kind: 'text' as const, text: 'Working on it, and done.' }] }
  render(ended)
  expect(said()).toBe('Reply finished')
  const node = container.querySelector('[data-ask-announcement] span')
  render({ ...ended, draft: 'next' })
  expect(container.querySelector('[data-ask-announcement] span')).toBe(node)
  // An error says so, and a pause says what the extension holding the chat says.
  render({ ...ended, status: 'running', items: [...ended.items, USER] })
  render({ ...ended, status: 'idle', items: [...ended.items, USER, { kind: 'error', text: 'The engine quit.' }] })
  expect(said()).toBe('Stopped with an error: The engine quit.')
  const paused = { text: 'Paused for usage limit · resumes at 7:31 AM', buttons: [], goesOn: true, extension: 'reconnect' }
  render({ ...ended, status: 'running', items: [...ended.items, USER, USER] })
  render({ ...ended, status: 'idle', items: [...ended.items, USER, USER, { kind: 'error', text: 'Usage limit reached' }], waits: [paused] })
  expect(said()).toBe('Paused for usage limit · resumes at 7:31 AM')
})

test('the live region says a Stop plainly, and a real error, such as Kothar quitting mid-turn, as an error', () => {
  const chat = chatOf('docs-site', 'running', [USER, { kind: 'text', text: 'Working on it' }])
  render(chat)
  render({ ...chat, status: 'idle', items: [...chat.items, { kind: 'error', text: 'Interrupted', errorKind: 'interrupted' }] })
  expect(said()).toBe('Reply stopped')
  // A log from before the core kept errorKind says just "Interrupted".
  render({ ...chat, status: 'running', items: [...chat.items, USER] })
  render({ ...chat, status: 'idle', items: [...chat.items, USER, { kind: 'error', text: 'Interrupted' }] })
  expect(said()).toBe('Reply stopped')
  render({ ...chat, status: 'running', items: [...chat.items, USER, USER] })
  render({ ...chat, status: 'idle', items: [...chat.items, USER, USER, { kind: 'error', text: 'Kothar quit during this turn', errorKind: 'other' }] })
  expect(said()).toBe('Stopped with an error: Kothar quit during this turn')
})
