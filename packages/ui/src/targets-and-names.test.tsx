// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, MessageActionInfo } from '@kothar/core/shared'
import { Chat } from './chat.tsx'
import { Switch } from './controls.tsx'
import { SettingRow } from './settings/rows.tsx'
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
  localStorage.clear()
  vi.unstubAllGlobals()
})

const wrap = (node: ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={{ duration: 0 }}>
      <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)

const ITEMS: Item[] = [
  { kind: 'user', text: 'What is left before the release?', entry: 0 },
  { kind: 'tool', toolId: 't1', name: 'Read', summary: 'CHANGELOG.md', state: 'done', output: '## 2.3.0' },
  { kind: 'text', text: 'Where it stands:\n\n- [x] Cart rounding fix\n- [ ] Changelog for **2.4**\n\nThe changelog blocks the tag.', entry: 1 },
  { kind: 'user', text: 'Write it.', entry: 2 },
  { kind: 'text', text: 'Done.', entry: 3 },
]

function render(options: { items?: Item[]; status?: ChatView['status']; from?: number; messageActions?: MessageActionInfo[] } = {}) {
  const view: ChatView = {
    id: 'c1',
    name: 'storefront',
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    status: options.status ?? 'idle',
    items: options.items ?? ITEMS,
    draft: '',
    queue: [],
    ...(options.from !== undefined && { from: options.from }),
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
          contextDefaults={{ agents: true, folders: true, files: true }}
          columnPx={720}
          notify={() => {}}
          workFolder={{ defaultPath: '/work', canSandbox: true }}
          {...(options.messageActions && { extensionUi: { chatId: 'c1', panels: [], commands: [], messageActions: options.messageActions } })}
        />,
      ),
    ),
  )
}

const press = (target: Element, key: string) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
const articles = () => [...container.querySelectorAll<HTMLElement>('[role="feed"] > [role="article"]')]

test('the message box and task checkboxes have names, and no unlabelled slider sits in the chat', () => {
  render()
  expect(container.querySelector('textarea')!.getAttribute('aria-label')).toBe('Message')
  const checks = [...container.querySelectorAll('[role="checkbox"][aria-readonly]')]
  expect(checks.map((c) => [c.getAttribute('aria-label'), c.getAttribute('aria-checked')])).toEqual([
    ['Cart rounding fix', 'true'],
    ['Changelog for 2.4', 'false'],
  ])
  expect(container.querySelector('input[type="range"]')).toBeNull()
})

const QUESTION: Item = {
  kind: 'question',
  requestId: 'q1',
  outcome: 'pending',
  questions: [
    { header: 'Range', question: 'Which releases?', multiSelect: false, options: [{ label: 'Since 2.0', description: '' }, { label: 'Latest only', description: '' }] },
    { header: 'Sections', question: 'Which sections?', multiSelect: true, options: [{ label: 'Fixes', description: '' }, { label: 'Features', description: '' }] },
  ],
}

test('a question says Pick one or Pick any, names answered tabs, and gives each choice its key', () => {
  render({ items: [ITEMS[0]!, QUESTION], status: 'waiting' })
  const card = container.querySelector<HTMLElement>('[data-question]')!
  const pick = () => card.querySelector('[data-pick]')!
  expect(pick().textContent).toBe('Pick one')
  const group = card.querySelector('[role="radiogroup"]')!
  expect(document.getElementById(group.getAttribute('aria-describedby')!)).toBe(pick())
  const choices = [...card.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  expect(choices.map((c) => c.getAttribute('aria-keyshortcuts'))).toEqual(['1', '2', '3'])
  expect(choices[0]!.querySelector('kbd')!.getAttribute('aria-hidden')).toBe('true')
  const tabs = () => [...card.querySelectorAll('[role="tab"]')]
  expect(tabs()[0]!.getAttribute('aria-label')).toBeNull()
  act(() => choices[0]!.click())
  expect(tabs()[0]!.getAttribute('aria-label')).toBe('Range (answered)')
  expect(tabs()[1]!.getAttribute('aria-label')).toBeNull()
  expect(pick().textContent).toBe('Pick any')
  expect(card.querySelector('[role="group"][aria-describedby]')).not.toBeNull()
})

test("only a row's switch toggles it: clicking its name or description does nothing", () => {
  function Rows() {
    const [on, setOn] = useState(false)
    return (
      <>
        <SettingRow name="Show notifications" description="When a chat needs you">
          <Switch label="Show notifications" checked={on} onChange={setOn} />
        </SettingRow>
        <SettingRow name="Folder">
          <button type="button">Choose…</button>
        </SettingRow>
      </>
    )
  }
  act(() => root.render(wrap(<Rows />)))
  const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!
  const [label, other] = [...container.querySelectorAll<HTMLElement>('[data-row-name]')]
  expect(label!.textContent).toContain('Show notifications')
  // Only the switch toggles: a click on the name or its description changes nothing.
  act(() => label!.querySelector('div')!.click())
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  act(() => label!.click())
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  act(() => other!.click())
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  act(() => toggle.click())
  expect(toggle.getAttribute('aria-checked')).toBe('true')
})

test("a pin mark sits against its message, once, and the others wait in the toolbar", () => {
  const messageActions: MessageActionInfo[] = [
    { extension: 'pins', id: 'pin', label: 'Pin', activeLabel: 'Unpin', icon: 'pin', kinds: ['user', 'talk'], marked: [1, 2] },
  ]
  render({ messageActions })
  const actionsIn = (entry: number) => [...container.querySelectorAll<HTMLElement>(`[data-entry="${entry}"] [data-message-action]`)]
  expect(actionsIn(1).map((b) => b.getAttribute('aria-label'))).toEqual(['Unpin'])
  expect(actionsIn(2).map((b) => b.getAttribute('aria-label'))).toEqual(['Unpin'])
  expect(actionsIn(0).map((b) => b.getAttribute('aria-label'))).toEqual(['Pin'])
  // A reply's mark leads its line, before Copy; a message's sits right against its bubble.
  const reply = actionsIn(1)[0]!
  const line = [...container.querySelectorAll<HTMLButtonElement>('[data-entry="1"] button')].filter((b) => b.dataset.messageAction || b.getAttribute('aria-label') === 'Copy reply')
  expect(line[0]).toBe(reply)
  const bubble = actionsIn(2)[0]!.nextElementSibling
  expect(bubble?.textContent).toBe('Write it.')
})

test('the transcript is a feed: arrows and Home/End move between messages, with their place in it', () => {
  render()
  const feed = container.querySelector<HTMLElement>('[role="feed"]')!
  expect(feed.getAttribute('aria-label')).toBe('Messages')
  const list = articles()
  expect(list.map((a) => [a.getAttribute('aria-label'), a.getAttribute('aria-posinset'), a.getAttribute('aria-setsize')])).toEqual([
    ['Your message', '1', '4'],
    ['Reply', '2', '4'],
    ['Your message', '3', '4'],
    ['Reply', '4', '4'],
  ])
  expect(list.every((a) => a.tabIndex === -1)).toBe(true)
  act(() => list[0]!.focus())
  press(list[0]!, 'ArrowDown')
  expect(document.activeElement).toBe(list[1])
  // From a control inside a message, too.
  const copy = list[1]!.querySelector<HTMLButtonElement>('button[aria-label="Copy reply"]')!
  act(() => copy.focus())
  press(copy, 'ArrowDown')
  expect(document.activeElement).toBe(list[2])
  press(list[2]!, 'ArrowUp')
  expect(document.activeElement).toBe(list[1])
  press(list[1]!, 'End')
  expect(document.activeElement).toBe(list[3])
  press(list[3]!, 'Home')
  expect(document.activeElement).toBe(list[0])
  // From a step row between messages: the nearest message that way.
  const step = container.querySelector<HTMLElement>('[data-item-kind]:not([role="article"]) button')!
  act(() => step.focus())
  press(step, 'ArrowUp')
  expect(document.activeElement).toBe(list[0])
  act(() => step.focus())
  press(step, 'ArrowDown')
  expect(document.activeElement).toBe(list[1])
})

test('the feed never takes arrows from the message box or an input', () => {
  render()
  const box = container.querySelector('textarea')!
  act(() => box.focus())
  press(box, 'ArrowUp')
  press(box, 'Home')
  expect(document.activeElement).toBe(box)
  const input = document.createElement('input')
  articles()[1]!.appendChild(input)
  act(() => input.focus())
  const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
  act(() => {
    input.dispatchEvent(event)
  })
  expect(event.defaultPrevented).toBe(false)
  expect(document.activeElement).toBe(input)
})

test("while older messages wait to load, the feed doesn't claim a size", () => {
  render({ from: 12 })
  expect(articles().map((a) => a.getAttribute('aria-setsize'))).toEqual(['-1', '-1', '-1', '-1'])
})
