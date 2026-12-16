// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatInfo, ClientMessage, EngineInfo, WorkFolder } from '@kothar/core/shared'
import chatSource from './chat.tsx?raw'
import { EmptyChat } from './chat/empty-chat.tsx'
import type { ToastItem } from './controls.tsx'
import { GetStartedDialog } from './get-started.tsx'
import mainSource from './main.tsx?raw'
import { WorkFolderDialog } from './settings/work-folder.tsx'
import { useShortcuts } from './shortcuts.ts'
import { ChatNav, NameDialog, nameTaken, type NameRequest } from './sidebar.tsx'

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

const engine = (change: Partial<EngineInfo>): EngineInfo =>
  ({ id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true, ...change }) as EngineInfo
const madeSpace = { id: 's1', name: 'storefront', folders: [], files: [], engine: 'fake', archived: false } as unknown as ChatInfo

function getStarted(engines: EngineInfo[], chats: ChatInfo[], close = vi.fn(), newSpace = vi.fn()) {
  render(
    <GetStartedDialog
      open
      close={close}
      engines={engines}
      accounts={[]}
      chats={chats}
      connected
      send={() => {}}
      openSettings={() => {}}
      newSpace={newSpace}
    />,
  )
  return { close, newSpace }
}

test("Get started's one primary button is the first unfinished step's, finished steps fold, and the count shows", () => {
  getStarted([engine({ enabled: false })], [])
  expect(dialog()!.textContent).toContain('0 of 2 done')
  expect(buttons(dialog()!).filter(isPrimary).map((b) => b.textContent)).toEqual(['Turn on'])

  getStarted([engine({})], [])
  expect(dialog()!.textContent).toContain('1 of 2 done')
  expect(buttons(dialog()!).filter(isPrimary).map((b) => b.textContent)).toEqual(['New space…'])
  const engineStep = document.querySelector('li[aria-label="Pick your AI, done"]')!
  const fold = engineStep.querySelector('button[aria-expanded]')!
  expect(fold.getAttribute('aria-expanded')).toBe('false')
  expect(engineStep.textContent).not.toContain('Check again')
  act(() => (fold as HTMLElement).click())
  expect(fold.getAttribute('aria-expanded')).toBe('true')
  expect(engineStep.textContent).toContain('Check again')
})

test('with no engine to turn on or sign in to, Check again is the primary', () => {
  getStarted([engine({ installed: false, signedIn: false, install: 'npm i -g fake' })], [])
  expect(buttons(dialog()!).filter(isPrimary).map((b) => b.textContent)).toEqual(['Check again'])
})

test('Get started says You’re set up when the last step gets done, then closes itself; not when it opens already done', async () => {
  const opener = document.body.appendChild(document.createElement('button'))
  opener.focus()
  const t = getStarted([engine({})], [])
  expect(t.close).not.toHaveBeenCalled()
  getStarted([engine({})], [madeSpace], t.close)
  expect(dialog()!.querySelector('[data-set-up]')!.textContent).toContain('You’re set up')
  expect(t.close).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(t.close).toHaveBeenCalledWith(true), { timeout: 3000 })

  act(() => root.render(<></>))
  const already = getStarted([engine({})], [madeSpace])
  expect(already.close).not.toHaveBeenCalled()
  expect(buttons(dialog()!).filter(isPrimary).map((b) => b.textContent)).toEqual(['Done'])
})

test('Get started that closes itself leaves focus for the message box instead of going back to its opener', async () => {
  const opener = document.body.appendChild(document.createElement('button'))
  opener.focus()
  const Harness = ({ chats }: { chats: ChatInfo[] }) => {
    const [open, setOpen] = useState(true)
    return (
      <GetStartedDialog
        open={open}
        close={() => setOpen(false)}
        engines={[engine({})]}
        accounts={[]}
        chats={chats}
        connected
        send={() => {}}
        openSettings={() => {}}
        newSpace={() => {}}
      />
    )
  }
  render(<Harness chats={[]} />)
  render(<Harness chats={[madeSpace]} />)
  await vi.waitFor(() => expect(dialog()).toBeNull(), { timeout: 3000 })
  expect(document.activeElement).not.toBe(opener)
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

test("the sidebar's New space, Get started's New space… and Home's New space… all open the New space dialog", () => {
  const Harness = () => {
    const [request, setRequest] = useState<NameRequest | null>(null)
    useShortcuts({ newSpace: () => setRequest({ kind: 'new' }) })
    return (
      <>
        <ChatNav chats={[]} selectedId="" connected send={() => {}} select={() => {}} askName={setRequest} />
        <EmptyChat chatId="c1" name="Home" home canAttach={false} connected />
        <NameDialog request={request} connected send={() => {}} close={() => setRequest(null)} />
      </>
    )
  }
  render(<Harness />)
  for (const open of [() => button('+New space')!, () => button('New space…')!]) {
    act(() => open().click())
    expect(dialog()!.textContent).toContain('New space')
    expect(fieldOf('Folder')).toBeTruthy()
    act(() => button('Cancel', dialog()!)!.click())
  }
  const t = getStarted([engine({})], [])
  act(() => button('New space…', dialog()!)!.click())
  expect(t.newSpace).toHaveBeenCalled()
})

function nameDialog(request: NameRequest, more: { chats?: ChatInfo[]; toasts?: ToastItem[]; pickFolder?: () => Promise<string | null> } = {}) {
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
  expect(t.sent).toEqual([{ type: 'chat.create', name: 'billing-api', folders: ['~/code/billing-api/'] }])
  expect(button('Creating…', dialog()!)!.disabled).toBe(true)
  expect(t.close).not.toHaveBeenCalled()
  t.rerender({ chats: [madeSpace] })
  expect(t.close).toHaveBeenCalled()
})

test('a folder the core refuses stays in the dialog with the reason', () => {
  const t = nameDialog({ kind: 'new' }, { toasts: [{ id: 3, kind: 'error', message: 'an old error' }] })
  type(fieldOf('Folder'), '/nowhere')
  submit()
  t.rerender({ toasts: [{ id: 3, kind: 'error', message: 'an old error' }, { id: 4, kind: 'error', message: "/nowhere doesn't exist." }] })
  expect(dialog()!.textContent).toContain("/nowhere doesn't exist.")
  expect(dialog()!.textContent).not.toContain('an old error')
  expect(t.close).not.toHaveBeenCalled()
  expect(button('Create', dialog()!)!.disabled).toBe(false)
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
  expect(t.sent).toEqual([{ type: 'chat.create', name: 'Docs', folders: ['/Users/me/code/docs-site'] }])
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

test('"Add a folder…" shows only in an empty space with no folder', () => {
  const addFolder = vi.fn()
  render(<EmptyChat chatId="c1" name="storefront" home={false} canAttach={false} connected addFolder={addFolder} />)
  act(() => button('Add a folder…')!.click())
  expect(addFolder).toHaveBeenCalled()
  render(<EmptyChat chatId="c1" name="storefront" home={false} folder="/code/storefront" canAttach={false} connected addFolder={addFolder} />)
  expect(button('Add a folder…')).toBeUndefined()
  render(<EmptyChat chatId="c1" name="storefront" home={false} canAttach={false} connected />)
  expect(button('Add a folder…')).toBeUndefined()
  render(<EmptyChat chatId="c1" name="Home" home canAttach={false} connected addFolder={addFolder} />)
  expect(button('Add a folder…')).toBeUndefined()
})

test('chat.tsx offers "Add a folder…" only to a top-level space with no folder that is not archived', () => {
  const chat = chatSource
  expect(chat).toContain('const canAddFolder = !chat.parentId && !chat.extension && !archived && !folder && chat.folders.length === 0')
  expect(chat).toContain('addFolder={canAddFolder ? () => void addFolder() : undefined}')
})

test('an empty chat offers three starters; one puts its prompt in that chat’s box, unsent', async () => {
  const { draftOf } = await import('./drafts.ts')
  render(<EmptyChat chatId="c9" name="storefront" home={false} folder="/code/storefront" canAttach={false} connected />)
  const chips = buttons().filter((b) => b.hasAttribute('data-starter'))
  expect(chips.map((b) => b.textContent)).toEqual(['Tour this folder', 'Suggest fixes', 'Write tests'])
  act(() => chips[0]!.click())
  expect(draftOf('c9')).toContain('quick tour of this folder')
  // A space with no folder has nothing to tour, so no starters.
  render(<EmptyChat chatId="c9" name="storefront" home={false} canAttach={false} connected />)
  expect(buttons().filter((b) => b.hasAttribute('data-starter'))).toHaveLength(0)
})

test("Home's first open offers How do I use Kothar? as a quiet starter: asked on a click, never on its own", async () => {
  const { draftOf } = await import('./drafts.ts')
  const ask = vi.fn()
  render(<EmptyChat chatId="main" name="Home" home canAttach={false} connected ask={ask} />)
  const chips = buttons().filter((b) => b.hasAttribute('data-starter'))
  expect(chips.map((b) => b.textContent)).toEqual(['How do I use Kothar?', 'What are spaces?', 'Plan my week'])
  // Nothing is sent just by showing them.
  expect(ask).not.toHaveBeenCalled()
  act(() => chips[0]!.click())
  expect(ask).toHaveBeenCalledWith('How do I use Kothar?')
  expect(draftOf('main') ?? '').toBe('')
  // Offline, they can't be clicked.
  render(<EmptyChat chatId="main" name="Home" home canAttach={false} connected={false} ask={ask} />)
  expect(buttons().filter((b) => b.hasAttribute('data-starter')).every((b) => b.disabled)).toBe(true)
})

test("chat.tsx sends Home's starter as the chat's message", () => {
  expect(chatSource).toContain("ask={(text) => send({ type: 'chat.send', chatId: chat.id, text })}")
})
