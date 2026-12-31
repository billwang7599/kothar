// @vitest-environment jsdom
// Sign in… on a signed-out account: the code box comes when the sign-in page's address does, a while after the press. It
// takes focus then, so the code can be pasted at once, but only after this user's press here, and only if focus is still
// where the press left it.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { Account, EngineAccounts } from '@kothar/core/shared'
import { Progress, SignInAgain } from './sign-in-again.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

beforeAll(async () => void (await Progress.late.start()))

let root: Root
let container: HTMLElement
let elsewhere: HTMLInputElement
beforeEach(() => {
  container = document.createElement('div')
  elsewhere = document.createElement('input')
  document.body.append(container, elsewhere)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  elsewhere.remove()
})

const account: Account = { id: 'a1', kind: 'login', label: 'me@example.com', signedIn: false }
const accounts = (login?: EngineAccounts['login']): EngineAccounts => ({ engine: 'codex', active: 'a1', apiKeys: false, accounts: [account], login })
const show = (login?: EngineAccounts['login']) => act(() => root.render(<SignInAgain accounts={accounts(login)} account={account} connected send={() => {}} label="Sign in…" />))
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)
const codeBox = () => container.querySelector<HTMLInputElement>('[aria-label="Sign-in code"]')
const WAITING = { accountId: 'a1' }
const ADDRESS = { accountId: 'a1', url: 'https://example.com/device' }

test('after Sign in… by keyboard, the code box takes focus when the address arrives', () => {
  show()
  button('Sign in…')!.focus()
  act(() => button('Sign in…')!.click())
  show(WAITING)
  expect(codeBox()).toBeNull()
  show(ADDRESS)
  expect(document.activeElement).toBe(codeBox())
})

test('after a click that leaves focus on the page (Safari), the code box takes it all the same', () => {
  show()
  ;(document.activeElement as HTMLElement | null)?.blur()
  act(() => button('Sign in…')!.click())
  show(WAITING)
  show(ADDRESS)
  expect(document.activeElement).toBe(codeBox())
})

test('in a dialog, which takes focus itself as the button goes (setup), the code box still takes it', () => {
  show()
  act(() => button('Sign in…')!.click())
  show(WAITING)
  container.tabIndex = -1
  container.focus()
  show(ADDRESS)
  expect(document.activeElement).toBe(codeBox())
})

test('once the user has gone on elsewhere, the code box arriving leaves focus there', () => {
  show()
  button('Sign in…')!.focus()
  act(() => button('Sign in…')!.click())
  show(WAITING)
  elsewhere.focus()
  show(ADDRESS)
  expect(document.activeElement).toBe(elsewhere)
})

test('a sign-in started elsewhere (another window) never moves focus', () => {
  show()
  show(WAITING)
  show(ADDRESS)
  expect(codeBox()).not.toBeNull()
  expect(document.activeElement).toBe(document.body)
})

test('Cancel before the address comes: a later sign-in from elsewhere doesn’t take focus', () => {
  show()
  button('Sign in…')!.focus()
  act(() => button('Sign in…')!.click())
  show(WAITING)
  act(() => button('Cancel')!.click())
  show()
  ;(document.activeElement as HTMLElement | null)?.blur()
  show(WAITING)
  show(ADDRESS)
  expect(document.activeElement).toBe(document.body)
})

test('failed, Try again starts it over, and its code box takes focus when it comes', () => {
  show({ accountId: 'a1', error: 'Login failed: Invalid authorization code' })
  expect(container.querySelector('[role="alert"]')!.textContent).toContain('Invalid authorization code')
  button('Try again')!.focus()
  act(() => button('Try again')!.click())
  show(WAITING)
  show(ADDRESS)
  expect(document.activeElement).toBe(codeBox())
  expect(container.textContent).toContain('If it shows a code, paste it here.')
})

test('until its code is in, the sign-in as it runs says the page is opening, with Cancel', async () => {
  vi.resetModules()
  const { SignInAgain: Fresh } = await import('./sign-in-again.tsx')
  act(() => root.render(<Fresh accounts={accounts(WAITING)} account={account} connected send={() => {}} />))
  expect(container.textContent).toBe('Opening the sign-in page…Cancel')
})
