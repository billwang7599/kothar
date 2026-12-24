// @vitest-environment jsdom
// Settings opened for a page (a kothar:settings link, the usage ring) puts focus in that page, not on the whole dialog:
// for a link to an engine (Account switching's "Add accounts in Settings → Engines"), on its Add account…. Opened by
// itself (⌘,) it stays as it was, and coming back from the Marketplace still lands on the row or button that opened it.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { EngineAccounts, EngineInfo, WorkFolder } from '@kothar/core/shared'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { settingAnchor } from './settings/search.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('max-width'), addEventListener: () => {}, removeEventListener: () => {} }))
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const CLAUDE: EngineInfo = { id: 'claude-code', name: 'Claude Code', enabled: true, installed: true, signedIn: true }
const CODEX: EngineInfo = { id: 'codex', name: 'Codex', enabled: true, installed: true, signedIn: true }
const accountsOf = (engine: string): EngineAccounts => ({ engine, active: 'default', apiKeys: false, accounts: [{ id: 'default', kind: 'login', signedIn: true, label: `${engine}@example.com` }] })

const show = (page: string, landing: boolean) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation}>
        <MotionConfig reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>
            <SettingsDialog
              open
              landing={landing}
              page={page as SettingsPage}
              openPage={() => {}}
              close={() => {}}
              engines={[CLAUDE, CODEX]}
              accounts={[accountsOf('claude-code'), accountsOf('codex')]}
              extensions={[]}
              modelLists={{ chat: [], workers: [] }}
              workFolder={{ defaultPath: '/w', canSandbox: true } as WorkFolder}
              chooseWorkFolder={() => {}}
              connected
              send={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

test('opened for a page: that page takes focus, not the dialog', () => {
  show('appearance', true)
  const active = document.activeElement as HTMLElement
  expect(active.getAttribute('role')).toBe('tabpanel')
  expect(active.textContent).toContain('Appearance')
})

test('a link to an engine: that engine’s Add account… takes focus', () => {
  // As the chat's Switch account and the setup screen link it.
  show('engines#accounts-codex', true)
  const active = document.activeElement as HTMLElement
  expect(active.hasAttribute('data-account-add')).toBe(true)
  expect(active.closest('#accounts-codex')).not.toBeNull()
})

test('a link to a row: the row’s first control takes focus', () => {
  show(`engines#${settingAnchor('engine', 'codex')}`, true)
  expect(document.activeElement?.closest(`#${settingAnchor('engine', 'codex')}`)).not.toBeNull()
})

test('opened by itself (⌘,): the dialog takes focus, as before', () => {
  show('appearance', false)
  expect(document.activeElement?.getAttribute('role')).toBe('dialog')
})
