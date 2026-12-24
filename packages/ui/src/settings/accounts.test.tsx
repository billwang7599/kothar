// @vitest-environment jsdom
// Settings → Engines → accounts, picked like a Wi-Fi network: each account's email over what it is, a check on the one
// in use, a click to use another, Remove in ⋯ (or a right-click) after a confirm, and one Add account… row.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage, EngineAccounts } from '@kothar/core/shared'
import { ConfirmDialog } from '../controls.tsx'
import { EngineAccountsSection } from './accounts.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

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
  expect(lines('default')).toEqual(['me2@home.test', 'Claude Pro · your terminal login'])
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
