// @vitest-environment jsdom
// The chat header's account menu: an icon, not the email; a menu of the accounts with a check on the active one, a
// divider and Manage accounts…; greyed out while the chat can't send; hidden with one account or the engine off.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage, EngineAccounts } from '@kothar/core/shared'
import type { SettingsPage } from '../settings.tsx'
import type { ChatView } from '../state.ts'
import { ChatHeader } from './header.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const chat: ChatView = {
  id: 'space',
  name: 'Payments',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
}

const TWO: EngineAccounts = {
  engine: 'claude-code',
  active: 'work',
  apiKeys: true,
  accounts: [
    { id: 'work', kind: 'login', signedIn: true, label: 'bill@work.example' },
    { id: 'home', kind: 'login', signedIn: true, label: 'bill@home.example' },
  ],
}
const ONE: EngineAccounts = { ...TWO, accounts: TWO.accounts.slice(0, 1) }

function header(accounts: EngineAccounts | undefined, over: { canSend?: boolean; engineOff?: boolean } = {}) {
  const sent: ClientMessage[] = []
  const opened: (SettingsPage | undefined)[] = []
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>
            <ChatHeader
              chat={chat}
              line={[chat]}
              workFolder={{ defaultPath: '/w', canSandbox: true }}
              accounts={accounts}
              engineOff={over.engineOff ?? false}
              canSend={over.canSend ?? true}
              send={(m) => sent.push(m)}
              openSettings={(page) => opened.push(page)}
              sidebarOpen
              toggleSidebar={() => {}}
              contextOpen={false}
              toggleContext={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return { sent, opened }
}

const trigger = () => document.querySelector<HTMLButtonElement>('[data-account-menu]')
const open = () => act(() => void trigger()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
const item = (id: string) => document.querySelector<HTMLElement>(`[data-account="${id}"]`)!

test('the header shows an account icon, not the email', () => {
  header(TWO)
  const header_ = host.querySelector('header')!
  expect(header_.textContent).not.toContain('bill@work.example')
  expect(trigger()!.getAttribute('aria-label')).toBe('Account: bill@work.example')
  expect(trigger()!.querySelector('svg')).not.toBeNull()
})

test('the menu lists each account with its email, a check on the active one, then a divider and Manage accounts…', () => {
  const { sent, opened } = header(TWO)
  open()
  const menu = document.querySelector('[role="menu"]')!
  expect(menu).not.toBeNull()
  expect(item('work').textContent).toBe('bill@work.exampleAdded in Kothar')
  expect(item('work').getAttribute('aria-checked')).toBe('true')
  expect(item('work').querySelector('svg')).not.toBeNull()
  expect(item('home').getAttribute('aria-checked')).toBe('false')
  expect(item('home').textContent).toBe('bill@home.exampleAdded in Kothar')
  expect(menu.querySelector('[role="separator"]')).not.toBeNull()
  expect(item('manage').textContent).toBe('Manage accounts…')

  act(() => item('home').click())
  expect(sent).toEqual([{ type: 'account.use', engine: 'claude-code', accountId: 'home' }])

  open()
  act(() => item('manage').click())
  expect(opened).toEqual(['accounts'])
})

test('choosing the active account sends nothing', () => {
  const { sent } = header(TWO)
  open()
  act(() => item('work').click())
  expect(sent).toEqual([])
})

test("it's greyed out while the chat can't send", () => {
  header(TWO, { canSend: false })
  expect(trigger()!.disabled).toBe(true)
})

test('with one account, or the engine off, or no accounts, there is no icon', () => {
  header(ONE)
  expect(trigger()).toBeNull()
  header(TWO, { engineOff: true })
  expect(trigger()).toBeNull()
  header(undefined)
  expect(trigger()).toBeNull()
})
