// @vitest-environment jsdom
// What Home says while General is unused: what to ask it, starters sent on a click, and the community extensions there are.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { SUGGESTED_EXTENSIONS, type ClientMessage, type ExtensionInfo } from '@kothar/core/shared'
import { SUGGESTED_LINE } from './chat/suggested-extensions.tsx'
import { draftOf, resetDraftsForTests, saveDraft } from './drafts.ts'
import { EngineBlockContext } from './engine-state.tsx'
import { NOTHING_WAITS } from './inbox-cards.ts'
import { InboxList } from './inbox-list.tsx'
import { forgetAsked } from './inbox-asked.ts'
import { showInbox } from './inbox-shown.ts'
import { setInboxTo } from './inbox-to.ts'
import { INBOX_TARGET, setWaiting } from './inbox.ts'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
Element.prototype.scrollIntoView ??= () => {}

const space = (id: string, name: string, over: Partial<ChatView> = {}): ChatView => ({
  id, name, folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T12:00:00.000Z',
  status: 'idle', items: [], draft: '', queue: [], ...over,
})
const general = (over: Partial<ChatView> = {}) => space('main', 'General', over)
const blog = space('blog', 'Blog')

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]

beforeEach(() => {
  showInbox(true)
  localStorage.clear()
  setInboxTo()
  for (const id of ['main', 'blog']) forgetAsked(id)
  sent = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setWaiting(0)
  resetDraftsForTests()
})

const render = (chats: ChatView[], over: Partial<ComponentProps<typeof InboxList>> = {}, signedOut = false) => {
  const list = <InboxList chats={chats} loaded extensions={[]} connected send={(m) => sent.push(m)} select={() => {}} newSpace={() => {}} {...over} />
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>
            {signedOut ? <EngineBlockContext value={() => ({ name: 'Claude Code', state: 'signedOut' })}>{list}</EngineBlockContext> : list}
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
const welcome = () => host.querySelector<HTMLElement>('[data-inbox-welcome]')
const starters = () => [...host.querySelectorAll<HTMLButtonElement>('[data-starter]')]
const line = () => host.querySelector('[data-inbox-line-of-spaces]')!.textContent
const picker = () => host.querySelector('[data-inbox-compose] [role="combobox"]')
const box = () => host.querySelector('textarea')!

test('a new user gets one line over the box and three questions under it; showing them sends nothing', () => {
  render([general()])
  expect(line()).toBe('What do you want to get done?')
  expect(welcome()!.querySelector('p')).toBeNull()
  expect(starters().map((b) => b.textContent)).toEqual(['How do I use Kothar?', 'What are spaces?', 'Plan my week'])
  expect(host.textContent).not.toContain(NOTHING_WAITS)
  expect(sent).toEqual([])
})

test('a question clicked goes to General whatever the box is set to, leaves the box’s text, and puts the cursor there', () => {
  setInboxTo({ id: 'blog', name: 'Blog' })
  saveDraft(INBOX_TARGET, 'half a thought')
  render([general(), blog])
  act(() => starters()[1]!.click())
  expect(sent).toMatchObject([{ type: 'chat.send', chatId: 'main', text: 'What are spaces in Kothar, and when should I make one?' }])
  expect(draftOf(INBOX_TARGET)).toBe('half a thought')
  expect(document.activeElement).toBe(box())
})

test('it goes with the first message in any space, for one line that says nothing waits, and stays away with General archived or gone', () => {
  for (const chats of [
    [general({ items: [{ kind: 'user', text: 'Hi' } as never] })],
    [general({ status: 'running' })],
    [general({ queue: [{ text: 'Hi' } as never] })],
    [general(), { ...blog, doneAt: '2026-01-02T00:00:00.000Z', readAt: '2026-01-02T00:00:01.000Z' }],
    [general({ archived: true }), blog],
    [blog],
  ]) {
    render(chats)
    expect(welcome()).toBeNull()
  }
  // The one line: nothing under the box says it again.
  expect(host.textContent!.match(/Nothing needs you/g)).toHaveLength(1)
})

test('with one space there’s nothing to pick, so no picker; it’s there from the second on, and when the one written to is gone', () => {
  render([general()])
  expect(picker()).toBeNull()
  expect(box().placeholder).toBe('Message General')
  render([general(), blog])
  expect(picker()!.textContent).toBe('General')
  act(() => setInboxTo({ id: 'gone', name: 'Gone' }))
  render([general()])
  expect(picker()!.textContent).toBe('Choose a space')
})

// jsdom lays nothing out, so this reads the rule. Folded to one line as the cursor left it, the box moved Set up away from
// under the finger, and it was never pressed.
test('by touch the box never folds to one line, with a picker in it or without', () => {
  render([general()])
  expect(document.querySelector('[data-inbox-compose]')!.getAttribute('data-composer')).toBe('inbox')
  expect(readFileSync(join(import.meta.dirname, 'touch.css'), 'utf8')).toMatch(/At rest the box is one line[^{]*\[data-composer\]:not\(\s*\[data-composer='inbox'\],/)
})

test('the questions wait while Kothar isn’t connected, and with the engine signed out a click says why', () => {
  render([general()], { connected: false })
  expect(starters().every((b) => b.disabled)).toBe(true)
  render([general()], {}, true)
  act(() => starters()[0]!.click())
  expect(sent).toEqual([])
  expect(host.textContent).toContain('Claude Code isn’t signed in.')
})

test('each suggestion says what its extension’s own manifest says first, so Git reads the same everywhere', () => {
  // kothar-git's manifest.json: "A Git tab for spaces with git folders: each checkout's branch, changes and pull request, …"
  expect(SUGGESTED_EXTENSIONS.find((s) => s.id === 'git')!.line).toBe("A Git tab for spaces with git folders: each checkout's branch, changes and pull request.")
})

test('a new user also gets one quiet line of community extensions, less those installed', () => {
  const line = () => host.querySelector('[data-suggested-extensions]')
  render([general()])
  expect(line()).toBeNull()
  render([general()], { suggest: true })
  expect(line()!.textContent).toBe(`${SUGGESTED_LINE} ${SUGGESTED_EXTENSIONS.map((s) => s.name).join(' · ')}`)
  const installed = (id: string) => ({ id, name: id, description: '', enabled: true, community: true, settings: [], values: {} }) as unknown as ExtensionInfo
  render([general()], { suggest: true, extensions: SUGGESTED_EXTENSIONS.map((s) => installed(s.id)) })
  expect(line()).toBeNull()
  render([general({ status: 'running' })], { suggest: true })
  expect(line()).toBeNull()
})
