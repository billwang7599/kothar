// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage, EngineAccounts } from '@kothar/core/shared'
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
})

function show(accounts: EngineAccounts, sent: ClientMessage[] = []) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <EngineAccountsSection accounts={accounts} engineName="Claude Code" connected send={(m) => sent.push(m)} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
const button = (name: string) => [...container.querySelectorAll('button')].filter((b) => b.textContent === name)

const base: EngineAccounts = {
  engine: 'claude-code',
  active: 'work',
  apiKeys: true,
  accounts: [
    { id: 'default', name: 'Default', kind: 'login', signedIn: true, label: 'me@home.test' },
    { id: 'work', name: 'Work', kind: 'login', signedIn: false, expired: true, label: 'me@work.test' },
  ],
}

test('a signed-out account says so quietly and offers Sign in again for that account', () => {
  const sent: ClientMessage[] = []
  show(base, sent)
  expect(container.textContent).toContain('Work (signed out)')
  expect(container.textContent).toContain('Its sign-in expired')
  expect(button('Sign in again')).toHaveLength(1)
  act(() => button('Sign in again')[0]!.click())
  expect(sent).toEqual([{ type: 'account.signInAgain', engine: 'claude-code', accountId: 'work' }])
})

test('signing in again shows on its row, and leaves Add account free', () => {
  const sent: ClientMessage[] = []
  show({ ...base, login: { name: 'Work', accountId: 'work', url: 'https://example.com/sign-in' } }, sent)
  expect(button('Sign in again')).toHaveLength(0)
  expect(container.querySelector('a[href="https://example.com/sign-in"]')).not.toBeNull()
  expect(container.textContent).toContain('Add account')
  expect(container.textContent).not.toContain('Signing in “Work”')
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Sign-in code"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, ' abc ')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => input.form!.requestSubmit())
  expect(sent).toEqual([{ type: 'account.code', engine: 'claude-code', code: 'abc' }])
})

test('a signed-in account, an API key, or an engine Kothar can only add keys to, gets no button', () => {
  show({ ...base, accounts: [base.accounts[0]!, { id: 'key', name: 'Key', kind: 'apiKey', signedIn: false }] })
  expect(button('Sign in again')).toHaveLength(0)
  show({ ...base, keysOnly: true })
  expect(button('Sign in again')).toHaveLength(0)
})
