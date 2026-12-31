// @vitest-environment jsdom
// When the open chat's engine is on but can't run (not installed, or not signed in): the banner offers the next step in
// place, the banners above the chat show one at a time, and the message box says why instead of sending into an
// unrelated error. Also the empty space's key hints, as two even rows.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ClientMessage, EngineAccounts, EngineInfo } from '@kothar/core/shared'
import { Banner, EngineBanner, TopBanners } from './banners.tsx'
import { Composer } from './chat/composer.tsx'
import { failedForSignIn } from './chat/error-words.ts'
import { setToastSink, type ToastRequest } from './controls.tsx'
import { EngineNote } from './chat/above-composer.tsx'
import { blockedWords, CONNECT_AI, EngineBlockContext, engineBlockOf, needsAi, NeedsAiContext } from './engine-state.tsx'
import { reloadShortcuts } from './shortcuts.ts'
import { Progress } from './sign-in-again.tsx'
import type { ChatView, modelMenu } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

beforeAll(async () => void (await Progress.late.start()))

let root: Root
let host: HTMLElement

beforeEach(() => {
  localStorage.clear()
  reloadShortcuts()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.head.querySelectorAll('style[data-test]').forEach((s) => s.remove())
  setToastSink(undefined)
})

const wrap = (node: ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={{ duration: 0 }}>
      <Tooltip.Provider>{node}</Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)
const render = (node: ReactNode) => act(() => root.render(wrap(node)))
const buttons = () => [...host.querySelectorAll('button')]
const buttonNamed = (text: string) => buttons().find((b) => b.textContent === text)

const CLAUDE: EngineInfo = { id: 'claude-code', name: 'Claude Code', enabled: true, installed: true, signedIn: false }
const MISSING: EngineInfo = { ...CLAUDE, installed: false, install: 'curl -fsSL https://claude.ai/install.sh | bash' }
const SIGNED_OUT: EngineAccounts = {
  engine: 'claude-code',
  active: 'default',
  apiKeys: true,
  accounts: [{ id: 'default', kind: 'login', signedIn: false }],
} as EngineAccounts

test('signed out: the banner signs in right there, with no detour through Settings', () => {
  const sent: ClientMessage[] = []
  const openEngines = vi.fn()
  render(<EngineBanner engine={CLAUDE} accounts={SIGNED_OUT} account={SIGNED_OUT.accounts[0]} send={(m) => sent.push(m)} openEngines={openEngines} />)
  expect(host.textContent).toContain('Claude Code · Not signed in.')
  expect(buttonNamed('Open Engines')).toBeUndefined()
  act(() => buttonNamed('Sign in…')!.click())
  expect(sent).toContainEqual({ type: 'account.signInAgain', engine: 'claude-code', accountId: 'default' })
  expect(openEngines).not.toHaveBeenCalled()
})

test('signed out: the sign-in it started shows its progress in the banner', () => {
  const running = { ...SIGNED_OUT, login: { accountId: 'default', url: 'https://example.test/sign-in' } } as EngineAccounts
  render(<EngineBanner engine={CLAUDE} accounts={running} account={running.accounts[0]} send={() => {}} openEngines={() => {}} />)
  expect(host.textContent).toContain('Finish in your browser')
  expect(buttonNamed('Cancel')).toBeTruthy()
})

test("not installed: the banner shows the engine's install command to copy, never runs it, and Check again looks again", () => {
  const sent: ClientMessage[] = []
  render(<EngineBanner engine={MISSING} send={(m) => sent.push(m)} openEngines={() => {}} />)
  expect(host.textContent).toContain('Claude Code · Not installed.')
  expect(host.querySelector('[data-install-command] code')?.textContent).toBe(MISSING.install)
  expect(host.querySelector('[aria-label="Copy the command that installs Claude Code"]')).not.toBeNull()
  expect(buttonNamed('Open Engines')).toBeUndefined()
  expect(sent).toEqual([])
  act(() => buttonNamed('Check again')!.click())
  expect(sent).toEqual([{ type: 'engines.detect' }])
})

test('an engine Kothar can neither sign in nor install still has Open Engines', () => {
  const keysOnly = { ...SIGNED_OUT, keysOnly: true } as EngineAccounts
  render(<EngineBanner engine={CLAUDE} accounts={keysOnly} account={keysOnly.accounts[0]} send={() => {}} openEngines={() => {}} />)
  expect(buttonNamed('Open Engines')).toBeTruthy()
  expect(buttonNamed('Sign in…')).toBeUndefined()
})

test('the banners above the chat show one at a time, the first one there first', () => {
  const style = document.createElement('style')
  style.dataset.test = ''
  style.textContent = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8').match(/\[data-top-banners\][^}]*}/)![0]
  document.head.append(style)
  render(
    <TopBanners>
      {null /* a banner with nothing to say renders nothing, and takes no turn */}
      <Banner tone="warning" data-first>
        Claude Code · Not signed in.
      </Banner>
      <Banner tone="info" data-second>
        Git and Notes are now in the Marketplace.
      </Banner>
    </TopBanners>,
  )
  const shown = (selector: string) => getComputedStyle(host.querySelector(selector)!).display !== 'none'
  expect(shown('[data-first]')).toBe(true)
  expect(shown('[data-second]')).toBe(false)
  // Once the first is dealt with, the next shows.
  render(
    <TopBanners>
      <Banner tone="info" data-second>
        Git and Notes are now in the Marketplace.
      </Banner>
    </TopBanners>,
  )
  expect(shown('[data-second]')).toBe(true)
})

test('main lists the banners inside TopBanners, most urgent first: the engine before news', () => {
  const main = readFileSync(join(import.meta.dirname, 'main.tsx'), 'utf8')
  const start = main.indexOf('<TopBanners>')
  const end = main.indexOf('</TopBanners>')
  expect(start).toBeGreaterThan(-1)
  const at = (tag: string) => {
    const i = main.indexOf(tag, start)
    expect(i, tag).toBeGreaterThan(start)
    expect(i, tag).toBeLessThan(end)
    return i
  }
  expect(at('This window isn’t signed in to Kothar')).toBeLessThan(at('<EngineBanner'))
  expect(at('<EngineBanner')).toBeLessThan(at('{restartText('))
  expect(at('{restartText(')).toBeLessThan(at('<MovedOutNotice'))
  expect(at('<MovedOutNotice')).toBeLessThan(at('<GitModeNotice'))
  expect(at('<GitModeNotice')).toBeLessThan(at('<UpdateNotice'))
})

test('engineBlockOf: an engine not installed, not signed in or off blocks, and says which', () => {
  expect(engineBlockOf([CLAUDE], [SIGNED_OUT], 'claude-code')).toEqual({ name: 'Claude Code', state: 'signedOut' })
  expect(engineBlockOf([MISSING], [], 'claude-code')).toEqual({ name: 'Claude Code', state: 'missing' })
  expect(engineBlockOf([{ ...CLAUDE, enabled: false }], [SIGNED_OUT], 'claude-code')).toEqual({ name: 'Claude Code', state: 'off' })
  expect(engineBlockOf([{ ...MISSING, enabled: false }], [], 'claude-code')).toEqual({ name: 'Claude Code', state: 'missing' })
  expect(engineBlockOf([{ ...CLAUDE, signedIn: true }], [], 'claude-code')).toBeUndefined()
  // Signed in as the account in use, even though the engine's own login is out.
  const work = { ...SIGNED_OUT, active: 'work', accounts: [...SIGNED_OUT.accounts, { id: 'work', kind: 'login', signedIn: true }] } as EngineAccounts
  expect(engineBlockOf([CLAUDE], [work], 'claude-code')).toBeUndefined()
})

test('needsAi: only while no engine at all can take a message, naming one that’s on', () => {
  const off = { ...MISSING, enabled: false }
  expect(needsAi([off, { ...off, id: 'codex' }], [])).toBe(CONNECT_AI)
  expect(needsAi([{ ...CLAUDE, enabled: false }], [])).toBe(CONNECT_AI)
  expect(needsAi([off, { ...CLAUDE, id: 'codex', name: 'Codex' }], [])).toBe('Codex isn’t signed in.')
  expect(needsAi([MISSING], [])).toBe('Claude Code isn’t installed.')
  expect(needsAi([MISSING, { ...CLAUDE, id: 'codex', signedIn: true }], [])).toBeUndefined()
  // Not known yet.
  expect(needsAi([], [])).toBeUndefined()
})

test('a chat with no engine on says what Home says, and leads to setup; another reason still leads to Settings', () => {
  const setUp = vi.fn()
  const openSettings = vi.fn()
  const note = (noEngineOn: boolean) =>
    render(
      <NeedsAiContext value={{ words: CONNECT_AI, setUp }}>
        <EngineNote chat={CHAT} noEngineOn={noEngineOn} connected send={() => {}} openSettings={openSettings} />
      </NeedsAiContext>,
    )
  note(true)
  expect(host.textContent).toBe('Connect an AI to start.Set up')
  act(() => buttonNamed('Set up')!.click())
  expect(setUp).toHaveBeenCalledOnce()
  note(false)
  act(() => buttonNamed('Open Settings')!.click())
  expect(openSettings).toHaveBeenCalledWith('models')
  expect(setUp).toHaveBeenCalledOnce()
})

const MENU = { value: undefined, choices: [], levels: [], thinking: undefined, runnable: true } as unknown as ReturnType<typeof modelMenu>
const CHAT = { id: 'c1', name: 'Website', folders: [], files: [], engine: 'claude-code', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle', items: [], draft: '', queue: [] } as unknown as ChatView

function composer(block: ReturnType<typeof engineBlockOf>) {
  const submit = vi.fn(() => true)
  render(
    <EngineBlockContext.Provider value={() => block}>
      <Composer
        chat={CHAT}
        connected
        pending={[]}
        unattach={() => {}}
        attach={async () => {}}
        canSend
        canQueue={false}
        canChange
        steers={false}
        questionWaits={false}
        menu={MENU}
        setModel={() => {}}
        stop={() => {}}
        submit={submit}
        interrupt={() => {}}
      />
    </EngineBlockContext.Provider>,
  )
  return { submit }
}

const box = () => host.querySelector<HTMLTextAreaElement>('textarea')!
const typeText = (text: string) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    set.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })

test('no engine ready: the message box says so, Send waits, and Enter says why instead of sending', () => {
  const toasts: ToastRequest[] = []
  setToastSink((t) => toasts.push(t))
  const { submit } = composer(engineBlockOf([CLAUDE], [SIGNED_OUT], 'claude-code'))
  const words = blockedWords({ name: 'Claude Code', state: 'signedOut' })
  expect(box().placeholder).toBe('Sign in to Claude Code to send')
  // Still typeable, so nothing typed is lost; it just doesn't look ready.
  expect(box().disabled).toBe(false)
  typeText('Hello')
  expect(host.querySelector<HTMLButtonElement>('[data-send]')!.disabled).toBe(true)
  act(() => box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(submit).not.toHaveBeenCalled()
  expect(toasts.map((t) => t.message)).toEqual([words.toast])
  expect(box().value).toBe('Hello')
})

test('not installed: the box says to install it', () => {
  composer(engineBlockOf([MISSING], [], 'claude-code'))
  expect(box().placeholder).toBe('Install Claude Code to send')
})

test('a ready engine sends as before', () => {
  const { submit } = composer(undefined)
  expect(box().placeholder).toBe('Message')
  typeText('Hello')
  act(() => box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(submit).toHaveBeenCalledOnce()
})

describe('the signed-out banner', () => {
  const AT = '2026-01-01T00:00:00.000Z'
  const banner = (detail: string, signInBelow = false) =>
    render(<EngineBanner engine={{ ...CLAUDE, detail }} accounts={SIGNED_OUT} account={SIGNED_OUT.accounts[0]} send={() => {}} openEngines={() => {}} signInBelow={signInBelow} />)

  test.each(['2.1.0', '2.1.0 (Claude Code)', 'codex-cli 0.9.1', 'agy 1.4.0-beta.2'])('leaves out the version %s', (detail) => {
    banner(detail)
    expect(host.querySelector('[data-notice-words]')!.textContent).toBe('Claude Code · Not signed in.')
  })

  test('keeps a detail that says what to do', () => {
    banner('Run agy in a terminal and sign in, or add an API key')
    expect(host.textContent).toContain('Run agy in a terminal and sign in')
  })

  test("leaves the sign-in to the chat's failed message while that offers it", () => {
    banner('2.1.0', true)
    expect(buttonNamed('Sign in…')).toBeUndefined()
    expect(buttonNamed('Open Engines')).toBeUndefined()
    expect(buttonNamed('Check again')).toBeTruthy()
  })

  test('only a last turn that failed for its sign-in offers it', () => {
    const failed = (text: string) =>
      ({
        id: 'c1',
        entries: [
          { type: 'user.message', at: AT, text: 'Hi' },
          { type: 'turn.completed', at: AT, error: text },
        ],
        items: [{ kind: 'error', text, entry: 1 }],
      }) as unknown as ChatView
    expect(failedForSignIn(failed('Invalid API key · Please run /login'))).toBe(true)
    expect(failedForSignIn(failed('Something odd'))).toBe(false)
    expect(failedForSignIn({ id: 'c1', items: [] } as unknown as ChatView)).toBe(false)
  })
})
