// @vitest-environment jsdom
// What only works at the computer Kothar runs on isn't shown on a paired device, and is on the computer, however narrow
// its window: each control is drawn as both here (paired-device.ts, phone/device-view.ts).
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import type { ClientMessage, CommandInfo, ContextItem, EngineAccounts, EngineInfo, ExtensionInfo } from '@kothar/core/shared'
import { appCommands, type AppCommandsContext } from './app-commands.ts'
import { EngineBanner } from './banners.tsx'
import { ChatImages } from './chat-image.tsx'
import { ChangesLine, resetChangesLine } from './chat/changes-line.tsx'
import { EMPTY_WORDS, EmptyChat } from './chat/empty-chat.tsx'
import { FoldersBody } from './chat/folders-body.tsx'
import { ChatHeader } from './chat/header.tsx'
import { NO_FOLDER_AWAY, NO_FOLDER_LABEL } from './chat/space-folders.tsx'
import { ADD_ON_COMPUTER } from './context-panel.tsx'
import { ConfirmDialog } from './controls.tsx'
import { receiveDamagedSpaces, resetDamagedSpaces } from './damaged-spaces-store.ts'
import { blockedWords, engineBlockOf } from './engine-state.tsx'
import { ExtensionViewer } from './extension-view.tsx'
import { FileLinks, fileLinksChecked, forgetFileLinks, repoPaths } from './file-links.tsx'
import { ImportSetupDialog, receiveSuggestions, resetSuggestions } from './import-projects.tsx'
import { Markdown } from './markdown.tsx'
import { MarketplaceDialog } from './marketplace.tsx'
import { NameDialog } from './name-dialog.tsx'
import { actsOnComputer, commandsHere } from './paired-device.ts'
import { deviceView } from './phone/device-view.ts'
import { settingsIndex } from './settings/search-index.ts'
import { ANCHORS } from './settings/search.ts'
import { EngineCard } from './setup-parts.tsx'
import { EngineAccountsSection } from './settings/accounts.tsx'
import { Progress, SIGN_IN_ON_COMPUTER, SignInAgain, signsInElsewhere } from './sign-in-again.tsx'
import { CHROME_ON_COMPUTER } from './settings/parts.tsx'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { ChatNav } from './sidebar.tsx'
import type { ChatView } from './state.ts'
import { startAppearance } from './themes.tsx'

const page = vi.hoisted(() => ({ paired: false }))
vi.mock('./phone/page.ts', async (original) => ({ ...(await original<typeof import('./phone/page.ts')>()), isPhonePage: () => page.paired }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

beforeAll(async () => void (await Progress.late.start()))

let root: Root
let container: HTMLElement
let sent: ClientMessage[]
// Which paths exist is asked on its own, in batches; these are about what a press does.
const send = (m: ClientMessage) => void (m.type !== 'files.check' && sent.push(m))

// The computer's window is as narrow as a phone's in all of these: only the device may tell them apart.
beforeEach(() => {
  page.paired = false
  sent = []
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width'), addEventListener() {}, removeEventListener() {} }))
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  startAppearance()
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  forgetFileLinks()
  resetChangesLine()
  resetDamagedSpaces()
  resetSuggestions()
  vi.unstubAllGlobals()
})

const render = (node: ReactNode) =>
  act(async () =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>
            {node}
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
/** Draws node as a paired device or as the computer. */
const as = async (paired: boolean, node: ReactNode) => {
  page.paired = paired
  act(() => root.unmount())
  root = createRoot(container)
  await render(node)
}
const words = () => document.body.textContent!
const buttons = () => [...document.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click())

const chat: ChatView = {
  id: 'c1',
  name: 'Payments API',
  folders: ['/p/api'],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
}
const folder: ContextItem = { section: 'folders', path: '/p/api', from: 'c1', text: '', instructions: [{ name: 'AGENTS.md', path: '/p/api/AGENTS.md', text: 'Rules' }] }
const market = { marketFailures: {}, themes: [], installed: [] }

describe('an engine whose sign-in goes back to localhost', () => {
  const engine: EngineInfo = { id: 'codex', name: 'Codex', enabled: true, installed: true, signedIn: false }
  const account = { id: 'default', kind: 'login' as const, signedIn: false }
  const local: EngineAccounts = { engine: 'codex', active: 'default', apiKeys: true, localSignIn: true, accounts: [account] }
  const coded: EngineAccounts = { ...local, localSignIn: undefined }
  const again = (accounts: EngineAccounts) => <SignInAgain accounts={accounts} account={account} connected send={send} />
  const banner = (accounts: EngineAccounts) => <EngineBanner engine={engine} accounts={accounts} account={account} send={send} openEngines={() => {}} />
  const card = (accounts: EngineAccounts) => (
    <EngineCard engine={engine} state="signedOut" canSignIn signInElsewhere={signsInElsewhere(accounts)} connected primary signIn={() => {}} turnOn={() => {}} />
  )

  test.each([['the failed message and Settings', again], ['the banner', banner], ['setup', card]])('%s say where to sign in, with no button', async (_, node) => {
    page.paired = true
    await as(true, node(local))
    expect(words()).toContain(SIGN_IN_ON_COMPUTER)
    expect(buttons().filter((b) => /^Sign in/.test(b!))).toEqual([])
  })
  test.each([['the failed message and Settings', again], ['the banner', banner], ['setup', card]])('%s keep the button on the computer, and for a sign-in that takes a code', async (_, node) => {
    for (const [paired, accounts] of [[false, local], [true, coded]] as const) {
      page.paired = paired
      await as(paired, node(accounts))
      expect(words()).not.toContain(SIGN_IN_ON_COMPUTER)
      expect(buttons().filter((b) => /^Sign in/.test(b!))).toHaveLength(1)
    }
  })
  test('one already started on the computer, or failed there, offers no link here either', async () => {
    for (const login of [{ accountId: 'default', url: 'https://example.test/', noCode: true }, { accountId: 'default', error: 'Timed out' }]) {
      await as(true, again({ ...local, login }))
      expect(container.textContent).toBe(SIGN_IN_ON_COMPUTER)
    }
  })
  test('one started on the computer in its browser offers no link here, though the engine can sign in here; a one-time code does', async () => {
    const browser = { accountId: 'default', url: 'https://example.test/', noCode: true }
    await as(true, again({ ...coded, login: browser }))
    expect(container.textContent).toBe(`${SIGN_IN_ON_COMPUTER}Cancel`)
    await as(false, again({ ...coded, login: browser }))
    expect(container.querySelector('a')).not.toBeNull()
    await as(true, again({ ...coded, login: { ...browser, away: true, userCode: 'WXYZ-12AB3' } }))
    expect(container.querySelector('[data-sign-in-code] code')!.textContent).toBe('WXYZ-12AB3')
    expect(words()).not.toContain(SIGN_IN_ON_COMPUTER)
  })
  test('goes by the way the account’s own provider signs in, when the engine has several', () => {
    page.paired = true
    const method = (id: string, more = {}) => ({ id, name: id, methods: [{ id: 'm', label: 'M', kind: 'login' as const, ...more }] })
    const accounts = { ...local, providers: [method('code'), method('browser', { localSignIn: true })] }
    expect(signsInElsewhere(accounts, { ...account, provider: 'code' })).toBe(false)
    expect(signsInElsewhere(accounts, { ...account, provider: 'browser' })).toBe(true)
  })
  test('the message box says the same as the banner', () => {
    page.paired = true
    const away = blockedWords(engineBlockOf([engine], [local], 'codex')!)
    expect(away.hint).toBe(`Codex isn't signed in · ${SIGN_IN_ON_COMPUTER}`)
    expect(away.toast).toContain(`${SIGN_IN_ON_COMPUTER};`)
    expect(blockedWords(engineBlockOf([engine], [coded], 'codex')!).hint).toContain('Sign in above')
    page.paired = false
    expect(blockedWords(engineBlockOf([engine], [local], 'codex')!).toast).toContain('Sign in above;')
  })
})

describe('Add account… in Settings', () => {
  const codex: EngineAccounts = { engine: 'codex', active: 'default', apiKeys: true, localSignIn: true, accounts: [{ id: 'default', kind: 'login', signedIn: true, label: 'me@home.test' }] }
  const key = { id: 'key', label: 'API key', kind: 'apiKey' as const }
  const browser = { id: 'browser', label: 'In the browser', kind: 'login' as const, localSignIn: true as const }
  const code = { id: 'code', label: 'With a code', kind: 'login' as const }
  const opencode: EngineAccounts = {
    ...codex,
    engine: 'opencode',
    providers: [
      { id: 'openai', name: 'OpenAI', methods: [browser, code, key] },
      { id: 'poe', name: 'Poe', methods: [browser, key] },
      { id: 'elsewhere', name: 'Elsewhere', methods: [browser] },
    ],
  }
  const section = (accounts: EngineAccounts) => <EngineAccountsSection accounts={accounts} connected send={send} />
  const add = () => container.querySelector<HTMLElement>('[data-account-add]')
  const press = (el: Element, key: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"], [role="menuitem"]')]
  const labels = () => options().map((o) => o.textContent)
  const openMenu = (el: Element) => press(el, 'Enter')
  const pick = async (label: string, option: string) => {
    await openMenu(container.querySelector(`[aria-label="${label}"]`)!)
    await press(options().find((o) => o.textContent === option)!, 'Enter')
  }
  const keyBox = () => container.querySelector('input[aria-label="API key"]')
  beforeEach(() => {
    HTMLElement.prototype.scrollIntoView = () => {}
    HTMLElement.prototype.hasPointerCapture = () => false
  })

  test('an engine with only that way: just an API key on a paired device, with where to sign in under it', async () => {
    await as(true, section(codex))
    await click(add())
    expect(labels()).toEqual([])
    expect(keyBox()).not.toBeNull()
    expect(words()).toContain(SIGN_IN_ON_COMPUTER)
    expect(buttons().filter((b) => /^Sign in/.test(b!))).toEqual([])
    expect(sent).toEqual([])
  })
  test('the words stand alone when a sign-in was all there was to add', async () => {
    await as(true, section({ ...codex, apiKeys: false }))
    expect(add()).toBeNull()
    expect(container.querySelector('[data-sign-in-elsewhere]')!.textContent).toBe(SIGN_IN_ON_COMPUTER)
  })
  test('OpenCode: a provider offers its code and key, and only the words when it has neither', async () => {
    await as(true, section(opencode))
    await click(add())
    await pick('Provider', 'OpenAI')
    expect(words()).not.toContain(SIGN_IN_ON_COMPUTER)
    await openMenu(container.querySelector('[aria-label="Sign-in method"]')!)
    expect(labels()).toEqual(['With a code', 'API key'])
    await press(options()[0]!, 'Enter')
    await act(async () => container.querySelector<HTMLFormElement>('[data-account-provider]')!.requestSubmit())
    expect(sent).toEqual([{ type: 'account.login', engine: 'opencode', provider: 'openai', method: 'code' }])

    await click(add())
    await pick('Provider', 'Poe')
    expect(keyBox()).not.toBeNull()
    expect(words()).toContain(SIGN_IN_ON_COMPUTER)
    await pick('Provider', 'Elsewhere')
    expect(keyBox()).toBeNull()
    expect(words()).toContain(SIGN_IN_ON_COMPUTER)
    expect(buttons().filter((b) => /^(Sign in|Add$)/.test(b!))).toEqual([])
  })
  test('OpenCode: Local models are added from a paired device too', async () => {
    await as(true, section({ ...opencode, local: { models: [] } }))
    await click(add())
    await pick('Provider', 'Local models')
    expect(words()).toContain('localhost means the computer Kothar runs on')
    await act(async () => container.querySelector<HTMLFormElement>('[data-local-form]')!.requestSubmit())
    expect(sent).toEqual([{ type: 'localModels.save', engine: 'opencode', url: 'http://localhost:11434' }])
  })
  test('Codex, which gives a one-time code when asked from here, offers its sign-in', async () => {
    await as(true, section({ ...codex, localSignIn: undefined }))
    await openMenu(add()!)
    expect(labels()).toEqual(['Sign in with ChatGPT', 'Use an API key'])
  })
  test('Claude Code, whose sign-in takes a code, and an engine with keys only are as on the computer', async () => {
    const claude: EngineAccounts = { ...codex, engine: 'claude-code', localSignIn: undefined }
    const keys: EngineAccounts = { ...claude, engine: 'keys', keysOnly: true }
    for (const paired of [true, false]) {
      await as(paired, section(claude))
      await openMenu(add()!)
      expect(labels()).toEqual(['Sign in with Claude', 'Use an API key'])
      await as(paired, section(keys))
      await click(add())
      expect(keyBox()).not.toBeNull()
      expect(words()).not.toContain(SIGN_IN_ON_COMPUTER)
    }
  })
  test('the computer offers every way', async () => {
    await as(false, section(codex))
    await openMenu(add()!)
    expect(labels()).toEqual(['Sign in with ChatGPT', 'Use an API key'])
    await as(false, section(opencode))
    await click(add())
    await pick('Provider', 'OpenAI')
    await openMenu(container.querySelector('[aria-label="Sign-in method"]')!)
    expect(labels()).toEqual(['In the browser', 'With a code', 'API key'])
    expect(words()).not.toContain(SIGN_IN_ON_COMPUTER)
  })
  test('one started on the computer offers no link here, unless its page takes a one-time code', async () => {
    const url = 'https://example.test/'
    const link = () => container.querySelector('[data-account-login] a')
    for (const accounts of [codex, opencode]) {
      await as(true, section({ ...accounts, login: { url, noCode: true } }))
      expect(link()).toBeNull()
      expect(words()).toContain(SIGN_IN_ON_COMPUTER)
      await as(false, section({ ...accounts, login: { url, noCode: true } }))
      expect(link()).not.toBeNull()
    }
    await as(true, section({ ...opencode, login: { url, noCode: true, userCode: 'AB12-CD34' } }))
    expect(container.querySelector('[data-sign-in-code] code')!.textContent).toBe('AB12-CD34')
    expect(buttons()).toContain('Open sign-in page ↗')
  })
})

describe('a space’s folders', () => {
  const body = <FoldersBody chat={chat} chats={[chat]} items={[folder]} readOnly={false} connected send={(m) => send(m)} failures={[]} dismiss={() => {}} />
  const open = () => click(container.querySelector('[data-path-row="folders"] button'))

  test('are listed on a paired device, with one line for adding and no terminal, editor or path box', async () => {
    await as(true, body)
    await open()
    expect(container.querySelectorAll('[data-path-row="folders"]')).toHaveLength(1)
    expect(words()).toContain('AGENTS.md')
    expect(container.querySelector('[data-add-elsewhere]')!.textContent).toBe(ADD_ON_COMPUTER)
    expect(container.querySelector('input')).toBeNull()
    expect(buttons().filter((b) => /Terminal|Finder|Add f|AGENTS\.md$/.test(b!))).toEqual([])
  })
  test('can be added and opened on the computer', async () => {
    await as(false, body)
    await open()
    expect(container.querySelector('[data-add-elsewhere]')).toBeNull()
    expect(container.querySelector('input')).not.toBeNull()
    expect(buttons().join()).toMatch(/Terminal/)
  })
  test('with none, the top bar and the empty chat don’t offer to add one on a paired device', async () => {
    const none = { ...chat, folders: [] }
    const both = (
      <>
        <ChatHeader chat={none} line={[none]} chats={[none]} items={[]} workFolder={{ defaultPath: '/w', canSandbox: true }} engineOff={false} send={(m) => send(m)} openSettings={() => {}} sidebarOpen toggleSidebar={() => {}} contextOpen={false} toggleContext={() => {}} connected />
        <EmptyChat chatId="c1" name="Payments" home={false} connected />
      </>
    )
    await as(true, both)
    expect(container.querySelector('[data-space-folders-button]')!.textContent).toBe(NO_FOLDER_AWAY)
    expect(words()).not.toContain(NO_FOLDER_LABEL)
    await as(false, both)
    expect(container.querySelector('[data-space-folders-button]')!.textContent).toBe(NO_FOLDER_LABEL)
    expect(EMPTY_WORDS.scratchOnly).not.toMatch(/folder to|add/i)
  })
})

describe('a file link', () => {
  const link = (path: string, viewer?: string, at = '') => (
    <FileLinks.Provider value={{ chatId: 'c1', send, connected: true, editor: 'Open in Zed', ...(viewer && { viewer }), repos: ['/p/api'] }}>
      <Markdown className="a" text={`See \`${path}${at}\`.`} />
    </FileLinks.Provider>
  )
  const show = async (paired: boolean, path: string, found: string, viewer?: string, at?: string) => {
    forgetFileLinks()
    await as(paired, link(path, viewer, at))
    act(() => fileLinksChecked({ type: 'files.checked', chatId: 'c1', paths: { [path]: found } }))
    sent = []
    return container.querySelector<HTMLElement>('[data-file-link]')!
  }
  const menu = async (el: HTMLElement) => {
    act(() => void el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 })))
    return [...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent)
  }
  const clipboard = () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }))
    return writeText
  }

  test('shows a picture here on a paired device', async () => {
    const el = await show(true, 'out/a.png', '/p/api/out/a.png')
    await click(el)
    expect(document.querySelector('[role="dialog"] img')!.getAttribute('src')).toContain(encodeURIComponent('/p/api/out/a.png'))
    expect(sent).toEqual([])
  })
  test('opens a git folder’s file in the viewer on a paired device', async () => {
    const el = await show(true, 'src/a.ts', '/p/api/src/a.ts', 'Open in Git', ':12')
    await click(el)
    expect(sent).toEqual([{ type: 'file.open', chatId: 'c1', path: '/p/api/src/a.ts', line: 12, in: 'viewer' }])
  })
  test('copies the path on a paired device when nothing there can show the file', async () => {
    for (const [path, found, viewer] of [['src/a.ts', '/p/api/src/a.ts'], ['b/c.md', '/elsewhere/b/c.md', 'Open in Git']] as const) {
      const writeText = clipboard()
      const el = await show(true, path, found, viewer)
      await click(el)
      expect(writeText).toHaveBeenCalledWith(found)
      expect(sent).toEqual([])
    }
  })
  test('has no app, terminal or Finder in its menu on a paired device, and has them on the computer', async () => {
    expect(await menu(await show(true, 'src/a.ts', '/p/api/src/a.ts', 'Open in Git'))).toEqual(['Open in Git', 'Copy path'])
    expect(await menu(await show(false, 'src/a.ts', '/p/api/src/a.ts', 'Open in Git'))).toEqual(['Open in Git', 'Open in Zed', 'Open folder in Terminal', expect.stringMatching(/^Show in /), 'Copy path'])
  })
  test('only a git folder counts as one the viewer can show', () => {
    expect(repoPaths([folder, { ...folder, path: '/p/git', git: true }], [])).toEqual(['/p/git'])
  })
})

test('a picture’s popup has no Finder or app button on a paired device', async () => {
  const node = (
    <ChatImages.Provider value={{ chatId: 'c1', send, connected: true }}>
      <Markdown className="a" text="![Chart](/p/api/chart.png)" />
    </ChatImages.Provider>
  )
  const names = async (paired: boolean) => {
    forgetFileLinks()
    await as(paired, node)
    await click(container.querySelector('img')!.closest('button'))
    act(() => fileLinksChecked({ type: 'files.checked', chatId: 'c1', paths: { '/p/api/chart.png': '/p/api/chart.png' } }))
    expect(document.querySelector('[role="dialog"] img')).not.toBeNull()
    return buttons().filter((b) => /^(Open|Show in .*)$/.test(b!))
  }
  expect(await names(true)).toEqual([])
  expect(await names(false)).toHaveLength(2)
})

test('a changed file has no Open file on a paired device', async () => {
  const node = <ChangesLine chatId="c1" changeKey="k" items={[{ kind: 'file', label: 'a.ts', path: '/p/api/a.ts', added: 1, removed: 0, diff: 0 }]} targets={{ names: {}, on: [], panels: [] }} connected send={send} openPanel={() => {}} noteViews={[]} />
  const has = async (paired: boolean) => {
    resetChangesLine()
    await as(paired, node)
    await click(container.querySelector('[data-changes-button]'))
    expect(container.querySelector('[data-change-diff]')).not.toBeNull()
    return buttons().includes('Open file')
  }
  expect([await has(true), await has(false)]).toEqual([false, true])
})

test('a space that couldn’t open has no Show in Finder on a paired device', async () => {
  const has = async (paired: boolean) => {
    await as(paired, <ChatNav chats={[chat]} selectedId="c1" connected send={send} select={() => {}} askName={() => {}} />)
    act(() => receiveDamagedSpaces({ type: 'snapshot', damaged: [{ id: 'a1', name: 'Alpha', dir: '/g/a1', reason: 'damaged' }] } as Parameters<typeof receiveDamagedSpaces>[0]))
    act(() => void container.querySelector('[data-damaged-space="a1"]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })))
    await vi.waitFor(() => expect(words()).toContain('Try again'))
    return /Show in (Finder|folder)/.test(words())
  }
  expect([await has(true), await has(false)]).toEqual([false, true])
})

test('New space asks only its name on a paired device', async () => {
  const node = <NameDialog request={{ kind: 'new' }} connected send={send} close={() => {}} />
  await as(true, node)
  expect(document.querySelectorAll('[role="dialog"] input')).toHaveLength(1)
  await as(false, node)
  expect(document.querySelectorAll('[role="dialog"] input')).toHaveLength(2)
})

test('Import from your setup takes no typed folder on a paired device', async () => {
  const has = async (paired: boolean) => {
    resetSuggestions()
    await as(paired, <ImportSetupDialog open connected send={send} close={() => {}} chats={[]} engines={[]} />)
    act(() => receiveSuggestions({ type: 'folders.suggested', folders: [] } as unknown as Parameters<typeof receiveSuggestions>[0]))
    return [!!document.querySelector('[role="dialog"] input:not([type="checkbox"])'), words().includes('Add a folder instead')]
  }
  expect(await has(true)).toEqual([false, false])
  expect((await has(false))[0]).toBe(true)
})

test('the Marketplace has no Install from folder on a paired device', async () => {
  const node = <MarketplaceDialog open startKind="extension" close={() => {}} market={{ ...market, catalog: { entries: [] } }} connected send={send} catalogOn />
  const has = async (paired: boolean) => {
    await as(paired, node)
    await click(document.querySelector('button[aria-label="More Marketplace actions"]'))
    return /from (a )?folder/i.test([...document.querySelectorAll('[data-menu]')].map((m) => m.textContent).join())
  }
  expect([await has(true), await has(false)]).toEqual([false, true])
})

describe('Settings', () => {
  const browser: ExtensionInfo = { id: 'browser', name: 'Browser', description: 'Lets agents use Chrome', enabled: true, settings: [], values: {}, settingsView: { view: { type: 'text', text: 'Load the extension' } } }
  const workFolder = { defaultPath: '/w', canSandbox: true, terminals: [{ id: 'terminal', name: 'Terminal' }], editors: [] }
  const settings = (start: SettingsPage) => (
    <SettingsDialog open page={start} openPage={() => {}} close={() => {}} engines={[]} accounts={[]} extensions={[browser]} modelLists={{ chat: [], planning: [], searching: [], workers: [] }} workFolder={workFolder as never} chooseWorkFolder={() => {}} connected send={send} />
  )
  const COMPUTERS = [ANCHORS.workFolder, ANCHORS.terminal, ANCHORS.editor, ANCHORS.openPdfs, ANCHORS.openPictures, ANCHORS.openOther]
  const there = () => COMPUTERS.filter((id) => document.getElementById(id))
  const found = () => {
    const anchors = new Set(settingsIndex({ engines: [], extensions: [], workFolder: workFolder as never }).map((e) => e.anchor))
    return COMPUTERS.filter((id) => anchors.has(id))
  }

  test('General and its search leave out the computer’s folder, terminal and apps on a paired device', async () => {
    await as(true, settings('general'))
    expect([there(), found()]).toEqual([[], []])
    expect(document.getElementById(ANCHORS.gitMode)).not.toBeNull()
    // Nor a heading named for what's gone.
    expect(words()).not.toContain('Work folder')
    await as(false, settings('general'))
    expect(there()).toContain(ANCHORS.workFolder)
    expect(there()).toContain(ANCHORS.terminal)
    // Search finds exactly what the page has.
    expect(found()).toEqual(there())
  })
  test('Browser says where Chrome is connected on a paired device', async () => {
    await as(true, settings('browser'))
    expect(words()).toContain(CHROME_ON_COMPUTER.description)
    expect(words()).not.toContain('Load the extension')
    await as(false, settings('browser'))
    expect(words()).not.toContain(CHROME_ON_COMPUTER.description)
    expect(words()).toContain('Load the extension')
  })
})

describe('extensions', () => {
  const commands = [
    { extension: 'browser', id: 'show', label: 'Show browser' },
    { extension: 'plan', id: 'plan', label: 'Show the plan' },
  ] as CommandInfo[]
  test('commands that act on the computer aren’t in ⌘K on a paired device', () => {
    const labels = () => appCommands({ chatId: 'c1', connected: true, commands, panels: [], extensions: [], settingsPages: [], send } as unknown as AppCommandsContext).map((c) => c.label)
    page.paired = true
    expect(commandsHere(commands).map((c) => c.id)).toEqual(['plan'])
    expect(labels()).not.toContain('Show browser')
    expect(labels()).toContain('Show the plan')
    page.paired = false
    expect(commandsHere(commands)).toEqual(commands)
    expect(labels()).toContain('Show browser')
  })
  test('only exact words count as acting on the computer', () => {
    for (const label of ['Show in Finder', 'Show in folder', 'Open in Terminal', 'Open folder in Terminal', 'Show browser']) expect(actsOnComputer(label)).toBe(true)
    for (const label of ['Open', 'Open in browser', 'Show', 'Add folder', 'Remove folder', 'Copy path']) expect(actsOnComputer(label)).toBe(false)
  })

  const finder: ExtensionView = { type: 'button', label: 'Show in Finder', action: { name: 'reveal' } }
  const stop: ExtensionView = { type: 'button', label: 'Stop', action: { name: 'stop' } }
  test('a view loses what only works at the computer, and what that leaves empty', () => {
    expect(
      deviceView({
        type: 'stack',
        children: [
          { type: 'section', title: 'Files', children: [{ type: 'row', children: [finder] }] },
          { type: 'row', children: [finder, stop] },
          { type: 'text', text: '/p/a.md', reveal: true },
          { type: 'link', text: 'localhost:3000', url: 'http://localhost:3000/' },
          { type: 'link', text: 'Docs', url: 'https://kothar.sh/docs' },
        ],
      }),
    ).toEqual({
      type: 'stack',
      children: [
        { type: 'row', children: [stop] },
        { type: 'text', text: '/p/a.md', reveal: false },
        { type: 'text', text: 'localhost:3000', tone: 'muted' },
        { type: 'link', text: 'Docs', url: 'https://kothar.sh/docs' },
      ],
    })
  })
  test('a view with nothing to leave out is unchanged, and one view is always answered with one object', () => {
    const view: ExtensionView = { type: 'stack', children: [stop, { type: 'text', text: 'Running' }] }
    expect(deviceView(view)).toEqual(view)
    expect(deviceView(view)).toBe(deviceView(view))
  })
  test('is drawn that way on a paired device only', async () => {
    const node = <ExtensionViewer view={{ type: 'row', children: [finder, stop] }} act={() => {}} />
    await as(true, node)
    expect(buttons()).toEqual(['Stop'])
    await as(false, node)
    expect(buttons()).toEqual(['Show in Finder', 'Stop'])
  })
})
