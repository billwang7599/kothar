// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatInfo, ClientMessage, WorkFolder } from '@kothar/core/shared'
import chatSource from './chat.tsx?raw'
import { EmptyChat } from './chat/empty-chat.tsx'
import mainSource from './main.tsx?raw'
import { WorkFolderDialog } from './settings/work-folder.tsx'
import { shortcutActions, useShortcuts } from './shortcuts.ts'
import { ChatNav, type NameRequest } from './sidebar.tsx'
import { NameDialog, nameTaken } from './name-dialog.tsx'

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
  document.body.innerHTML = ''
})

const wrap = (node: ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={{ duration: 0 }}>
      <Tooltip.Provider>{node}</Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)
const render = (node: ReactNode) => act(() => root.render(wrap(node)))
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const buttons = (within: ParentNode = document) => [...within.querySelectorAll('button')]
const button = (text: string, within: ParentNode = document) => buttons(within).find((b) => b.textContent === text)
const isPrimary = (b: Element) => b.className.split(' ').includes('enabled:bg-accent')
const submit = () => act(() => document.querySelector<HTMLFormElement>('form[role="dialog"], [role="dialog"] form')!.requestSubmit())
const type = (input: HTMLInputElement, value: string) => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const fieldOf = (label: string) =>
  [...dialog()!.querySelectorAll('label')].find((l) => l.textContent!.startsWith(label))!.querySelector('input')!

const workFolder = { path: undefined, defaultPath: '/Users/me/Kothar' } as unknown as WorkFolder

test('the work-folder dialog opens with the default filled in, its primary button enabled, and Enter accepts it', () => {
  const sent: ClientMessage[] = []
  render(<WorkFolderDialog open workFolder={workFolder} connected send={(m) => sent.push(m)} toasts={[]} />)
  const input = dialog()!.querySelector('input')!
  expect(input.value).toBe('/Users/me/Kothar')
  const use = button('Use this folder', dialog()!)!
  expect(use.disabled).toBe(false)
  expect(isPrimary(use)).toBe(true)
  expect(buttons(dialog()!).filter(isPrimary)).toEqual([use])
  expect(button('Use default', dialog()!)).toBeUndefined()
  expect(dialog()!.textContent).not.toContain('Default:')
  submit()
  expect(sent).toEqual([{ type: 'workFolder.set', path: '/Users/me/Kothar' }])
})

const madeSpace = { id: 's1', name: 'storefront', folders: [], files: [], engine: 'fake', archived: false } as unknown as ChatInfo

test('the setup screen is the one first-run surface: no Get started dialog, auto-open or shortcut', () => {
  expect(mainSource).not.toMatch(/GetStarted|getStarted|get-started/)
  expect(shortcutActions().map((a) => a.id)).not.toContain('getStarted')
  // Settings → Engines' Setup and the palette's Open setup reopen it on Pick your AI.
  expect(mainSource).toContain("start={setupAgain ? 'ai' : setupGate.start}")
  expect(mainSource).toContain('openSetup={openSetup}')
  expect(mainSource).toContain('setup: openSetup,')
})

test('first run takes the default work folder without a dialog; the dialog opens only if the core refuses it', () => {
  const main = mainSource
  expect(main).toContain("send({ type: 'workFolder.set', path: state.workFolder.defaultPath })")
  expect(main).toContain('open={(firstRun && defaultRefused) || changingWorkFolder}')
  expect(main).not.toContain('open={firstRun || changingWorkFolder}')
})

test('a new space doesn’t open a Context tab: there is none', () => {
  expect(mainSource).not.toContain('CONTEXT_SHOWN_KEY')
  expect(mainSource).not.toContain("showPanelTab('context')")
})

test('main.tsx sends every New space entry to the one dialog', () => {
  const main = mainSource
  expect(main).toContain("const newSpace = useCallback(() => setNameRequest({ kind: 'new' }), [])")
  expect(main).toContain('newSpace: () => connected && newSpace(),')
  expect(main).toContain('newSpace={newSpace}')
  // No space open's New space… (no-space-open.tsx) gets the same newSpace.
  expect(main).toContain('<NoSpaceOpen loaded={state.loaded} connected={connected} newSpace={newSpace} />')
  // The sidebar's nav props are passed as one object to the memoized sidebar.
  expect(main).toContain('askName: setNameRequest,')
  expect(main.match(/setNameRequest\(\{ kind: 'new' \}\)/g)).toHaveLength(1)
})

test("the sidebar's New space opens the New space dialog, and Home's empty chat doesn't repeat it", () => {
  const Harness = () => {
    const [request, setRequest] = useState<NameRequest | null>(null)
    useShortcuts({ newSpace: () => setRequest({ kind: 'new' }) })
    return (
      <>
        <ChatNav chats={[]} selectedId="" connected send={() => {}} select={() => {}} askName={setRequest} />
        <EmptyChat chatId="c1" name="Home" home connected />
        <NameDialog request={request} connected send={() => {}} close={() => setRequest(null)} />
      </>
    )
  }
  render(<Harness />)
  expect(button('New space…')).toBeUndefined()
  act(() => button('New space')!.click())
  expect(dialog()!.textContent).toContain('New space')
  expect(fieldOf('Folder')).toBeTruthy()
  act(() => button('Cancel', dialog()!)!.click())
})

function nameDialog(request: NameRequest, more: { chats?: ChatInfo[]; refused?: { request: number; message: string }; pickFolder?: () => Promise<string | null> } = {}) {
  const sent: ClientMessage[] = []
  const close = vi.fn()
  render(<NameDialog request={request} connected send={(m) => sent.push(m)} close={close} {...more} />)
  return { sent, close, rerender: (change: typeof more) => render(<NameDialog request={request} connected send={(m) => sent.push(m)} close={close} {...more} {...change} />) }
}

test('New space asks for the Name first, focused, with the optional Folder below it', () => {
  nameDialog({ kind: 'new' }, { pickFolder: async () => null })
  const fields = [...dialog()!.querySelectorAll('input')]
  expect(fields).toEqual([fieldOf('Name'), fieldOf('Folder')])
  expect(document.activeElement).toBe(fieldOf('Name'))
  const text = dialog()!.textContent!
  expect(text.indexOf('Name')).toBeLessThan(text.indexOf('Folder'))
  expect(text.indexOf('Folder')).toBeLessThan(text.indexOf('Optional'))
})

test('a typed folder fills in an untouched name, but never one the user typed', () => {
  nameDialog({ kind: 'new' })
  type(fieldOf('Folder'), '~/code/web')
  expect(fieldOf('Name').value).toBe('web')
  type(fieldOf('Name'), 'Website')
  type(fieldOf('Folder'), '~/code/web-app')
  expect(fieldOf('Name').value).toBe('Website')
})

test('a typed folder fills in the name, the space is made with it, and the dialog closes once it exists', () => {
  const request: NameRequest = { kind: 'new' }
  const t = nameDialog(request)
  type(fieldOf('Folder'), '~/code/billing-api/')
  expect(fieldOf('Name').value).toBe('billing-api')
  submit()
  expect(t.sent).toEqual([{ type: 'chat.create', name: 'billing-api', folders: ['~/code/billing-api/'], request: expect.any(Number) }])
  expect(button('Creating…', dialog()!)!.disabled).toBe(true)
  expect(t.close).not.toHaveBeenCalled()
  t.rerender({ chats: [madeSpace] })
  expect(t.close).toHaveBeenCalled()
})

test('a folder the core refuses stays in the dialog with the reason, which goes once the folder changes', () => {
  const t = nameDialog({ kind: 'new' })
  type(fieldOf('Folder'), '/nowhere')
  submit()
  const { request } = t.sent[0] as { request: number }
  // Only the answer to this try counts, never an earlier one's.
  t.rerender({ refused: { request: request - 1, message: 'an old error' } })
  expect(dialog()!.textContent).not.toContain('an old error')
  expect(button('Creating…', dialog()!)).toBeTruthy()
  t.rerender({ refused: { request, message: "/nowhere doesn't exist." } })
  expect(dialog()!.textContent).toContain("/nowhere doesn't exist.")
  const reason = document.getElementById(fieldOf('Folder').getAttribute('aria-describedby')!)!
  expect(reason.textContent).toBe("/nowhere doesn't exist.")
  expect(t.close).not.toHaveBeenCalled()
  expect(button('Create', dialog()!)!.disabled).toBe(false)
  type(fieldOf('Folder'), '/somewhere')
  expect(dialog()!.textContent).not.toContain("doesn't exist.")
  // Its room stays (the same element, empty), so the dialog doesn't change height as a reason comes and goes.
  expect(reason.isConnected).toBe(true)
  // Tried again, the old answer isn't taken for the new one's.
  submit()
  expect(dialog()!.textContent).not.toContain("doesn't exist.")
  expect((t.sent[1] as { request: number }).request).not.toBe(request)
})

test("picking a folder fills in the name, but never over a name the user typed", async () => {
  const pickFolder = vi.fn(async () => '/Users/me/code/docs-site')
  const t = nameDialog({ kind: 'new' }, { pickFolder })
  await act(async () => button('Choose…', dialog()!)!.click())
  expect(fieldOf('Folder').value).toBe('/Users/me/code/docs-site')
  expect(fieldOf('Name').value).toBe('docs-site')
  type(fieldOf('Name'), 'Docs')
  await act(async () => button('Choose…', dialog()!)!.click())
  expect(fieldOf('Name').value).toBe('Docs')
  submit()
  expect(t.sent).toEqual([{ type: 'chat.create', name: 'Docs', folders: ['/Users/me/code/docs-site'], request: expect.any(Number) }])
})

test('without a folder, the space is made with its name alone and the dialog closes at once', () => {
  const t = nameDialog({ kind: 'new' })
  type(fieldOf('Name'), 'scratch')
  submit()
  expect(t.sent).toEqual([{ type: 'chat.create', name: 'scratch' }])
  expect(t.close).toHaveBeenCalled()
})

test('a taken name shows a note under the field, and the space is still made', () => {
  const home = { ...madeSpace, id: 'main', name: 'Home', extension: 'home' } as ChatInfo
  const t = nameDialog({ kind: 'new' }, { chats: [madeSpace, home] })
  type(fieldOf('Name'), ' Storefront ')
  const note = [...dialog()!.querySelectorAll('p')].find((p) => p.textContent === 'A space with this name exists.')!
  expect(note).toBeTruthy()
  expect(fieldOf('Name').getAttribute('aria-describedby')).toBe(note.id)
  submit()
  expect(t.sent).toEqual([{ type: 'chat.create', name: ' Storefront ' }])
  expect(nameTaken([home], 'home')).toBe(false)
})

test('an empty space has no Add a folder… of its own: the header\'s folder button is the one way', () => {
  render(<EmptyChat chatId="c1" name="storefront" home={false} connected />)
  expect(buttons().some((b) => b.textContent?.includes('Add a folder'))).toBe(false)
  expect(document.body.textContent).toContain('folder button above')
  render(<EmptyChat chatId="c1" name="storefront" home={false} folder="/code/storefront" connected />)
  expect(buttons().some((b) => b.textContent?.includes('Add a folder'))).toBe(false)
  // chat.tsx no longer wires one in.
  expect(chatSource).not.toContain('addFolder')
  expect(chatSource).not.toContain('canAddFolder')
})

test('a space\'s empty chat offers no starters: just its line and the message box', () => {
  render(<EmptyChat chatId="c9" name="storefront" home={false} folder="/code/storefront" connected />)
  expect(buttons().filter((b) => b.hasAttribute('data-starter'))).toHaveLength(0)
})

test("Home's first open offers How do I use Kothar? as a quiet starter: asked on a click, never on its own", async () => {
  const { draftOf } = await import('./drafts.ts')
  const ask = vi.fn()
  render(<EmptyChat chatId="main" name="Home" home connected ask={ask} />)
  const chips = buttons().filter((b) => b.hasAttribute('data-starter'))
  expect(chips.map((b) => b.textContent)).toEqual(['How do I use Kothar?', 'What are spaces?', 'Plan my week'])
  // Nothing is sent just by showing them.
  expect(ask).not.toHaveBeenCalled()
  act(() => chips[0]!.click())
  expect(ask).toHaveBeenCalledWith('How do I use Kothar?')
  expect(draftOf('main') ?? '').toBe('')
  // Offline, they can't be clicked.
  render(<EmptyChat chatId="main" name="Home" home connected={false} ask={ask} />)
  expect(buttons().filter((b) => b.hasAttribute('data-starter')).every((b) => b.disabled)).toBe(true)
})

test("chat.tsx sends Home's starter as the chat's message", () => {
  expect(chatSource).toMatch(/ask=\{\(text\) => \{\s+send\(\{ type: 'chat\.send', chatId: chat\.id, text \}\)/)
})

test("with no engine that can run (setup skipped), Home's starters wait: a click would only fail with an error", () => {
  const ask = vi.fn()
  render(<EmptyChat chatId="main" name="Home" home connected ask={ask} cantRun />)
  const chips = buttons().filter((b) => b.hasAttribute('data-starter'))
  expect(chips).toHaveLength(3)
  expect(chips.every((b) => b.disabled)).toBe(true)
  act(() => chips[0]!.click())
  expect(ask).not.toHaveBeenCalled()
  // chat.tsx says so whenever its own message box gives way to the engine note.
  expect(chatSource).toContain('cantRun={engineOff}')
})
