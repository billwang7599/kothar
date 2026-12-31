// @vitest-environment jsdom
// Settings → Engines → accounts, picked like a Wi-Fi network: each account's email over what it is, a check on the one
// in use, a click to use another, Remove in ⋯ (or a right-click) after a confirm, and one Add account… row.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, EngineAccounts } from '@kothar/core/shared'
import { ConfirmDialog, escapeClaimed } from '../controls.tsx'
import { readiness } from '../engine-state.tsx'
import { Progress } from '../sign-in-again.tsx'
import { EngineAccountsSection } from './accounts.tsx'
import { searchSettings, settingsIndex } from './search-index.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

beforeAll(async () => void (await Progress.late.start()))

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

function show(accounts: EngineAccounts, sent: ClientMessage[] = [], engineName = 'Claude Code') {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider>
            <EngineAccountsSection accounts={accounts} engineName={engineName} connected send={(m) => sent.push(m)} />
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
const button = (name: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll('button')].filter((b) => b.textContent === name)
const row = (id: string) => container.querySelector<HTMLElement>(`[data-account="${id}"]`)!
const pick = (id: string) => row(id).querySelector<HTMLButtonElement>('[data-account-pick]')!
const lines = (id: string) => [
  row(id).querySelector('[data-account-name]')!.textContent,
  row(id).querySelector('[data-account-detail]')!.textContent,
]
// A dropdown's rows, or the ⋯'s Actions list's (its entries are options).
const menuItem = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="option"]')].find((i) => i.textContent === name)
const open = (trigger: HTMLElement) =>
  act(() => {
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    trigger.click()
  })
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const settle = () => act(async () => {})

const base: EngineAccounts = {
  engine: 'claude-code',
  active: 'work',
  apiKeys: true,
  accounts: [
    { id: 'default', kind: 'login', signedIn: true, label: 'me2@home.test', plan: 'Claude Pro' },
    { id: 'work', kind: 'login', signedIn: true, label: 'me@work.test', plan: 'Claude Max' },
    { id: 'key', kind: 'apiKey', signedIn: true, label: 'API key ••••1234' },
  ],
}

test('every account is its email over what it is, with a check on the one in use and no buttons or badges', () => {
  show(base)
  expect(lines('default')).toEqual(['me2@home.test', 'Claude Pro · signed in on this computer'])
  expect(lines('work')).toEqual(['me@work.test', 'Claude Max · added in Kothar'])
  expect(lines('key')).toEqual(['API key ending 1234', 'Added in Kothar'])
  expect(pick('work').getAttribute('aria-pressed')).toBe('true')
  expect(row('work').querySelector('[data-account-check]')).not.toBeNull()
  expect(row('default').querySelector('[data-account-check]')).toBeNull()
  // No Use, Active or Remove at rest, and no name to type to add one.
  expect(container.textContent).not.toMatch(/\bUse\b|Active|Remove/)
  expect(container.querySelector('input')).toBeNull()
})

test('the account in use shows no check while it is signed out or its login expired', () => {
  show({ ...base, active: 'default', accounts: [{ id: 'default', kind: 'login', signedIn: false }] })
  expect(lines('default')[0]).toBe('Not signed in')
  expect(pick('default').getAttribute('aria-pressed')).toBe('true')
  expect(row('default').querySelector('[data-account-check]')).toBeNull()
  show({ ...base, accounts: base.accounts.map((a) => (a.id === 'work' ? { ...a, expired: true as const } : a)) })
  expect(row('work').querySelector('[data-account-check]')).toBeNull()
})

test('clicking an account uses it; clicking the one in use does nothing', () => {
  const sent: ClientMessage[] = []
  show(base, sent)
  act(() => pick('work').click())
  expect(sent).toEqual([])
  act(() => pick('key').click())
  expect(sent).toEqual([{ type: 'account.use', engine: 'claude-code', accountId: 'key' }])
})

test('up and down move between the rows, and Enter picks', () => {
  const sent: ClientMessage[] = []
  show(base, sent)
  const key = (k: string) =>
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))
  act(() => pick('default').focus())
  key('ArrowDown')
  expect(document.activeElement).toBe(pick('work'))
  key('ArrowDown')
  key('ArrowDown')
  expect(document.activeElement?.hasAttribute('data-account-add')).toBe(true)
  key('Home')
  expect(document.activeElement).toBe(pick('default'))
  key('End')
  key('ArrowUp')
  expect(document.activeElement).toBe(pick('key'))
})

test('Remove is in the ⋯ menu, asks first, then removes; the terminal login has none', async () => {
  const sent: ClientMessage[] = []
  show(base, sent)
  expect(row('default').querySelector('[aria-label^="More for"]')).toBeNull()
  open(row('key').querySelector<HTMLElement>('[aria-label="More for API key ending 1234"]')!)
  act(() => menuItem('Remove…')!.click())
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Remove API key ending 1234 and delete the saved key?')
  act(() => button('Remove', dialog)[0]!.click())
  await settle()
  expect(sent).toEqual([{ type: 'account.remove', engine: 'claude-code', accountId: 'key' }])
})

test('Add account… offers a sign-in or an API key, neither asking for a name', () => {
  const sent: ClientMessage[] = []
  show(base, sent)
  const add = () => container.querySelector<HTMLElement>('[data-account-add]')!
  expect(add().textContent).toBe('Add account…')
  open(add())
  expect(menuItem('Sign in with Claude')).toBeDefined()
  act(() => menuItem('Sign in with Claude')!.click())
  expect(sent).toEqual([{ type: 'account.login', engine: 'claude-code' }])

  open(add())
  act(() => menuItem('Use an API key')!.click())
  const input = container.querySelector<HTMLInputElement>('input[aria-label="API key"]')!
  expect(input.type).toBe('password')
  type(input, 'sk-new-5678')
  act(() => input.form!.requestSubmit())
  expect(sent.at(-1)).toEqual({ type: 'account.addApiKey', engine: 'claude-code', key: 'sk-new-5678' })
  // The row comes back once the key is sent.
  expect(add().textContent).toBe('Add account…')
})

test('with only one way to add, Add account… goes straight to it', () => {
  const sent: ClientMessage[] = []
  show({ ...base, apiKeys: false }, sent, 'Codex')
  act(() => container.querySelector<HTMLElement>('[data-account-add]')!.click())
  expect(sent).toEqual([{ type: 'account.login', engine: 'claude-code' }])
  show({ ...base, keysOnly: true })
  act(() => container.querySelector<HTMLElement>('[data-account-add]')!.click())
  expect(container.querySelector('input[aria-label="API key"]')).not.toBeNull()
})

test('a new sign-in shows in the Add row: where to finish it, a code to paste, and Cancel', () => {
  const sent: ClientMessage[] = []
  show({ ...base, login: { url: 'https://example.com/sign-in' } }, sent)
  expect(container.querySelector('[data-account-add]')).toBeNull()
  expect(container.textContent).toContain('Signing in…')
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Sign-in code"]')!
  type(input, ' abc ')
  act(() => input.form!.requestSubmit())
  act(() => button('Cancel')[0]!.click())
  expect(sent).toEqual([
    { type: 'account.code', engine: 'claude-code', code: 'abc' },
    { type: 'account.cancelLogin', engine: 'claude-code' },
  ])
})

// A server's Codex sign-in, by device code: no browser opens on the server, so the card is the code and its page.
const DEVICE_HELP = 'The code works for 15 minutes. If ChatGPT says device code sign-in is off, turn it on, then sign in again.'
const codex: EngineAccounts = { ...base, engine: 'codex', apiKeys: false }
const device = { url: 'https://auth.openai.com/codex/device', noCode: true, userCode: 'WXYZ-12AB3', instructions: DEVICE_HELP }

test('a device sign-in shows the code to type, Copy, the page in a new tab and its words, and never a browser window', () => {
  const sent: ClientMessage[] = []
  const opened = vi.spyOn(window, 'open').mockReturnValue(null)
  show({ ...codex, login: device }, sent, 'Codex')
  const status = container.querySelector<HTMLElement>('[data-account-login]')!
  expect(status.getAttribute('role')).toBe('status')
  expect(status.textContent).toContain('Enter this code on the sign-in page')
  expect(status.textContent).not.toMatch(/browser window|opened/)
  const code = status.querySelector('[data-sign-in-code] code')!
  expect(code.textContent).toBe('WXYZ-12AB3')
  // Whole on one line and selected by one click; a screen reader hears it a character at a time.
  expect(code.classList).toContain('whitespace-nowrap')
  expect((code as HTMLElement).style.userSelect).toBe('all')
  expect(status.querySelector('.sr-only')!.textContent).toBe('W X Y Z - 1 2 A B 3')
  expect(status.querySelector('[aria-label="Copy the code"]')).not.toBeNull()
  expect(status.textContent).toContain(DEVICE_HELP)
  expect(container.querySelector('input[aria-label="Sign-in code"]')).toBeNull()
  act(() => button('Open sign-in page ↗')[0]!.click())
  expect(opened).toHaveBeenCalledWith('https://auth.openai.com/codex/device', '_blank', 'noopener,noreferrer')
  act(() => button('Cancel')[0]!.click())
  expect(sent).toEqual([{ type: 'account.cancelLogin', engine: 'codex' }])
  opened.mockRestore()
})

test('a Mac’s browser sign-in is as it was: finish in the window that opened, with the link as a fallback', () => {
  show({ ...codex, login: { url: 'https://auth.openai.com/oauth/authorize', noCode: true } }, [], 'Codex')
  const status = container.querySelector<HTMLElement>('[data-account-login]')!
  expect(status.textContent).toBe('Signing in…Finish in the browser window that opened. No window? Open the sign-in linkCancel')
  expect(status.querySelector('a[href="https://auth.openai.com/oauth/authorize"]')!.getAttribute('target')).toBe('_blank')
  expect(status.querySelector('[data-sign-in-code]')).toBeNull()
})

test('before the link comes: the Mac says its window opened, and a sign-in with no browser there doesn’t', () => {
  show({ ...codex, login: {} }, [], 'Codex')
  expect(container.querySelector('[data-account-login]')!.textContent).toBe('Signing in…Finish in the browser window that opened.Cancel')
  show({ ...codex, login: { away: true } }, [], 'Codex')
  expect(container.querySelector('[data-account-login]')!.textContent).toBe('Signing in…Opening the sign-in page…Cancel')
})

test('an engine with providers shows a device code the same way', () => {
  const providers = [{ id: 'github-copilot', name: 'GitHub Copilot', methods: [{ id: 'gh', label: 'GitHub', kind: 'login' as const }] }]
  show({ ...base, engine: 'opencode', providers, login: { url: 'https://github.com/login/device', noCode: true, userCode: 'AB12-CD34' } }, [], 'OpenCode')
  const status = container.querySelector<HTMLElement>('[data-account-login]')!
  expect(status.querySelector('[data-sign-in-code] code')!.textContent).toBe('AB12-CD34')
  // Without a code, its link and words are as they were.
  show({ ...base, engine: 'opencode', providers, login: { url: 'https://example.com/p', noCode: true } }, [], 'OpenCode')
  expect(container.querySelector('[data-account-login]')!.textContent).toBe('Signing in…Open the sign-in pageCancel')
})

const expired: EngineAccounts = {
  ...base,
  accounts: [base.accounts[0]!, { id: 'work', kind: 'login', signedIn: false, expired: true, label: 'me@work.test' }],
}

test('a signed-out account says so quietly and offers Sign in again for that account', () => {
  const sent: ClientMessage[] = []
  show(expired, sent)
  expect(lines('work')).toEqual(['me@work.test', 'Sign-in expired'])
  expect(button('Sign in again')).toHaveLength(1)
  act(() => button('Sign in again')[0]!.click())
  expect(sent).toEqual([{ type: 'account.signInAgain', engine: 'claude-code', accountId: 'work' }])
})

test('a terminal login that was never signed in offers Sign in… on its row, unless the engine asks which provider first', () => {
  const sent: ClientMessage[] = []
  const signedOut: EngineAccounts = { ...base, active: 'default', accounts: [{ id: 'default', kind: 'login', signedIn: false }] }
  show(signedOut, sent)
  act(() => button('Sign in…', row('default'))[0]!.click())
  expect(sent).toEqual([{ type: 'account.signInAgain', engine: 'claude-code', accountId: 'default' }])
  // Its steps take a line of their own, so they never squeeze the name.
  show({ ...signedOut, login: { accountId: 'default', url: 'https://example.com/sign-in' } })
  expect(row('default').querySelector('[role="status"]')!.parentElement!.className).toContain('basis-full')
  show({ ...signedOut, providers: [] })
  expect(button('Sign in…')).toHaveLength(0)
  show({ ...signedOut, keysOnly: true })
  expect(button('Sign in…')).toHaveLength(0)
})

test('signing in again shows on its row, and leaves Add account free', () => {
  const sent: ClientMessage[] = []
  show({ ...expired, login: { accountId: 'work', url: 'https://example.com/sign-in' } }, sent)
  expect(button('Sign in again')).toHaveLength(0)
  expect(row('work').querySelector('a[href="https://example.com/sign-in"]')).not.toBeNull()
  expect(container.querySelector('[data-account-add]')).not.toBeNull()
  const input = row('work').querySelector<HTMLInputElement>('input[aria-label="Sign-in code"]')!
  type(input, ' abc ')
  act(() => input.form!.requestSubmit())
  expect(sent).toEqual([{ type: 'account.code', engine: 'claude-code', code: 'abc' }])
})

test('signing in again by device code shows the code on its row, in the same live region', () => {
  const sent: ClientMessage[] = []
  show({ ...expired, login: { accountId: 'work', away: true } }, sent)
  const status = row('work').querySelector<HTMLElement>('[role="status"]')!
  expect(status.textContent).toContain('Opening the sign-in page…')
  show({ ...expired, login: { accountId: 'work', ...device } }, sent)
  // The same element, so a screen reader announces the code as it arrives.
  expect(row('work').querySelector('[role="status"]')).toBe(status)
  expect(status.textContent).toContain('Enter this code on the sign-in page')
  expect(status.textContent).not.toMatch(/Finish in your browser/)
  expect(status.querySelector('[data-sign-in-code] code')!.textContent).toBe('WXYZ-12AB3')
  expect(status.textContent).toContain(DEVICE_HELP)
  act(() => button('Cancel', status)[0]!.click())
  expect(sent).toEqual([{ type: 'account.cancelLogin', engine: 'claude-code' }])
})

test('a signed-in account, an API key, or an engine Kothar can only add keys to, gets no Sign in again', () => {
  show({ ...base, accounts: [base.accounts[0]!, { id: 'key', kind: 'apiKey', signedIn: false }] })
  expect(button('Sign in again')).toHaveLength(0)
  expect(lines('key')).toEqual(['API key', 'Key file missing'])
  show({ ...expired, keysOnly: true })
  expect(button('Sign in again')).toHaveLength(0)
})

// The browser doesn't always have :hover when a click lands (the first click into the window, after a menu closes under
// a still pointer, a tap). An ⋯ that was click-through until its row was hovered let that click land on the row, which
// switched accounts instead of opening the menu.
test('an account’s ⋯ takes a click without a hover first, and shows on touch screens', () => {
  show(base)
  const more = row('key').querySelector<HTMLElement>('[aria-label="More for API key ending 1234"]')!
  for (let at: Element | null = more; at && at !== container; at = at.parentElement) expect(at.classList).not.toContain('pointer-events-none')
  const wrap = more.closest<HTMLElement>('[class*="opacity-0"]')!
  expect(wrap.classList).toContain('[@media(hover:none)]:opacity-100')
  expect(wrap.classList).toContain('group-has-[:focus-visible]/account:opacity-100')
})

// OpenCode: many providers, and local models from a server on this computer, which any of its accounts can run.
const opencode: EngineAccounts = {
  engine: 'opencode',
  active: 'default',
  apiKeys: false,
  accounts: [{ id: 'default', kind: 'login', signedIn: true, label: 'Anthropic API key' }],
  providers: [{ id: 'anthropic', name: 'Anthropic', group: 'Popular', methods: [{ id: 'api', label: 'API key', kind: 'apiKey' }] }],
  local: { models: [] },
}
const localRow = () => container.querySelector<HTMLElement>('[data-local-models]')
// The provider dropdown, opened and picked from with the keyboard (jsdom has no pointer capture for Radix's Select).
const enter = (el: Element) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
const openProviders = () => enter(container.querySelector('button[aria-label="Provider"]')!)

test('Add account… offers Local models: one address, Ollama’s filled in, and Save reads its models', () => {
  const sent: ClientMessage[] = []
  show(opencode, sent, 'OpenCode')
  act(() => container.querySelector<HTMLElement>('[data-account-add]')!.click())
  openProviders()
  enter(menuItem('Local models')!)
  const url = container.querySelector<HTMLInputElement>('[data-local-url]')!
  expect(url.value).toBe('http://localhost:11434')
  expect(container.querySelector('[data-local-key]')).toBeNull()
  expect(container.querySelector('[data-local-help]')!.textContent).toContain('set Context length to 64k')
  expect(container.querySelector('[data-local-help]')!.textContent).toContain('localhost means the computer Kothar runs on')
  act(() => url.form!.requestSubmit())
  expect(sent).toEqual([{ type: 'localModels.save', engine: 'opencode', url: 'http://localhost:11434' }])
  expect(container.querySelector('[data-local-form]')).toBeNull()
})

test('Esc asks before dropping an address that was changed, emptied too, and not one left as it was', async () => {
  show(opencode, [], 'OpenCode')
  const url = () => container.querySelector<HTMLInputElement>('[data-local-url]')
  const start = () => {
    act(() => container.querySelector<HTMLElement>('[data-account-add]')!.click())
    openProviders()
    enter(menuItem('Local models')!)
  }
  // As the Settings window hands Esc on.
  const esc = async () => {
    url()!.addEventListener('keydown', (e) => escapeClaimed(e), { once: true })
    act(() => void url()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    await settle()
  }
  start()
  await esc()
  expect(url()).toBeNull()
  start()
  type(url()!, '')
  await esc()
  expect(url()).not.toBeNull()
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain('Discard this server?')
})

test('a saved server is a row under the accounts: where it is, how many models, and which it left out', () => {
  show({ ...opencode, local: { url: 'http://localhost:11434', saved: true, ollama: true, models: ['qwen3:8b'], noTools: ['gemma:2b'] } }, [], 'OpenCode')
  expect(localRow()!.textContent).toContain('Local models')
  expect(localRow()!.querySelector('[data-local-detail]')!.textContent).toBe("localhost:11434 · 1 model · 1 can't use tools")
  // Not offered again while one is saved.
  act(() => container.querySelector<HTMLElement>('[data-account-add]')!.click())
  openProviders()
  expect(menuItem('Anthropic')).toBeDefined()
  expect(menuItem('Local models')).toBeUndefined()
})

test("a saved Ollama that gives models too short a context says so on its row", () => {
  show({ ...opencode, local: { url: 'http://localhost:11434', saved: true, ollama: true, models: ['qwen3:4b'], short: { model: 'qwen3:4b', tokens: 4096 } } }, [], 'OpenCode')
  expect(localRow()!.querySelector('[data-local-short]')!.textContent).toContain('Ollama gives qwen3:4b only 4,096 tokens')
})

test('clicking the row edits the address; a key goes in only when asked for', () => {
  const sent: ClientMessage[] = []
  show({ ...opencode, local: { url: 'http://gpu-box:1234', saved: true, models: ['coder'] } }, sent, 'OpenCode')
  act(() => localRow()!.querySelector<HTMLElement>('[data-local-edit]')!.click())
  const url = container.querySelector<HTMLInputElement>('[data-local-url]')!
  expect(url.value).toBe('http://gpu-box:1234')
  expect(container.querySelector('[data-local-help]')!.textContent).not.toContain('localhost')
  act(() => container.querySelector<HTMLElement>('[data-local-add-key]')!.click())
  type(container.querySelector<HTMLInputElement>('[data-local-key]')!, ' sk-local ')
  act(() => url.form!.requestSubmit())
  expect(sent).toEqual([{ type: 'localModels.save', engine: 'opencode', url: 'http://gpu-box:1234', apiKey: 'sk-local' }])
})

test('a check that failed says why, with the command to type; one never saved is dismissed without asking', () => {
  const sent: ClientMessage[] = []
  const error = 'No models yet. Run `ollama pull qwen3` in a terminal, then save again.'
  show({ ...opencode, local: { url: 'http://localhost:11434', models: [], error } }, sent, 'OpenCode')
  const shown = localRow()!.querySelector('[data-local-error]')!
  expect(shown.textContent).toBe('No models yet. Run ollama pull qwen3 in a terminal, then save again.')
  expect(shown.querySelector('code')!.textContent).toBe('ollama pull qwen3')
  open(localRow()!.querySelector<HTMLElement>('[aria-label="More for Local models"]')!)
  act(() => menuItem('Dismiss')!.click())
  expect(sent).toEqual([{ type: 'localModels.remove', engine: 'opencode' }])
})

test('a server that wants a key opens with the key field; removing a saved one asks first', async () => {
  const sent: ClientMessage[] = []
  const local = { url: 'https://models.example.com', saved: true as const, models: ['m'], error: 'models.example.com turned down the key.', needsKey: true as const }
  show({ ...opencode, local }, sent, 'OpenCode')
  open(localRow()!.querySelector<HTMLElement>('[aria-label="More for Local models"]')!)
  act(() => menuItem('Remove…')!.click())
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Remove the local models at models.example.com?')
  act(() => button('Remove', dialog)[0]!.click())
  await settle()
  expect(sent).toEqual([{ type: 'localModels.remove', engine: 'opencode' }])
  act(() => localRow()!.querySelector<HTMLElement>('[data-local-edit]')!.click())
  expect(container.querySelector('[data-local-key]')).not.toBeNull()
})

test('Settings search finds Local models by Ollama, on engines that run them', () => {
  const engines = [
    { id: 'opencode', name: 'OpenCode', enabled: true, installed: true, signedIn: true, localModels: true as const },
    { id: 'codex', name: 'Codex', enabled: true, installed: true, signedIn: true },
  ]
  const found = searchSettings(settingsIndex({ engines, extensions: [] }), 'ollama')
  expect(found.map((e) => [e.label, e.anchor])).toEqual([['Local models', 'accounts-opencode']])
})

test('the saved key is only offered for the address it was saved with, and never shown', () => {
  show({ ...opencode, local: { url: 'https://models.example.com', saved: true, models: ['m'], key: true } }, [], 'OpenCode')
  act(() => localRow()!.querySelector<HTMLElement>('[data-local-edit]')!.click())
  const key = () => container.querySelector<HTMLInputElement>('[data-local-key]')!
  expect([key().type, key().value, key().placeholder]).toEqual(['password', '', 'Saved key'])
  type(container.querySelector<HTMLInputElement>('[data-local-url]')!, 'https://other.example.com')
  expect(key().placeholder).toBe('Paste the key')
})

test('a check that runs again keeps the last one’s words, so nothing below moves', () => {
  const local = { url: 'http://localhost:11434', saved: true as const, ollama: true as const, models: ['qwen3:4b'], error: "Can't reach Ollama at localhost:11434. Is it running?" }
  show({ ...opencode, local: { ...local, checking: true } }, [], 'OpenCode')
  expect(localRow()!.querySelector('[data-local-detail]')!.textContent).toBe('Checking localhost:11434…')
  expect(localRow()!.querySelector('[data-local-error]')!.textContent).toBe(local.error)
})

test('a model with a short context of its own is told apart from the server’s setting', () => {
  show({ ...opencode, local: { url: 'http://localhost:11434', saved: true, ollama: true, models: ['a'], short: { model: 'a', tokens: 8192, ownLimit: true } } }, [], 'OpenCode')
  expect(localRow()!.querySelector('[data-local-short]')!.textContent).toBe('a is set to only 8,192 tokens, too few for agents. Raise its num_ctx to 65536 or pick another model.')
})

test('a signed-out engine with a local server can run', () => {
  const engine = { id: 'opencode', enabled: true, installed: true, signedIn: true }
  const signedOut = { ...opencode, accounts: [{ id: 'default', kind: 'login' as const, signedIn: false }] }
  expect(readiness(engine, signedOut)).toBe('signedOut')
  expect(readiness(engine, { ...signedOut, local: { url: 'http://localhost:11434', saved: true, models: ['a'] } })).toBe('ready')
})
