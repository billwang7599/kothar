// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { EngineInfo } from '@kothar/core/shared'
import { issueUrl, macosVersion, openIssue, reportedEngine } from './report-issue.ts'
import { SearchPalette } from './search.tsx'
import { reloadShortcuts, shortcutActions } from './shortcuts.ts'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (change: Partial<ChatView>): ChatView => ({
  id: 'web',
  name: 'Website',
  folders: ['/Users/sam/secret-project'],
  files: [],
  engine: 'claude-code',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [{ kind: 'user', id: 'u1', text: 'my API key is sk-123' } as unknown as ChatView['items'][number]],
  draft: 'half a thought',
  queue: [],
  ...change,
})

const engine = (id: string, name: string, change: Partial<EngineInfo> = {}): EngineInfo =>
  ({ id, name, enabled: true, installed: true, signedIn: true, ...change }) as EngineInfo

const ENGINES = [
  engine('claude-code', 'Claude Code'),
  engine('codex', 'Codex'),
  engine('pi', 'pi', { enabled: false }),
  engine('acp-mine', 'Acme internal agent', { acp: { name: 'Acme internal agent', command: 'acme' } as EngineInfo['acp'] }),
]

test('the bug form gets the version, macOS and engine in its own fields', () => {
  const url = new URL(issueUrl('bug', { version: '0.2.0', macos: '15.5', engine: 'Claude Code' }))
  expect(url.origin + url.pathname).toBe('https://github.com/billwang7599/kothar/issues/new')
  expect(Object.fromEntries(url.searchParams)).toEqual({ template: 'bug.yml', version: '0.2.0', macos: '15.5', engine: 'Claude Code' })
})

test('the feature form, fields encoded, blanks left out and long values cut', () => {
  const url = issueUrl('feature', { version: ' ', engine: 'a&b=c '.repeat(30) })
  expect(url).toContain('template=feature.yml')
  expect(url).not.toContain('version=')
  expect(url).not.toContain('macos=')
  const value = new URL(url).searchParams.get('engine')!
  expect(value.length).toBe(60)
  expect(url).not.toContain('a&b=c')
})

test("the engine is the chat's, else every engine that's on; an added agent is never named", () => {
  expect(reportedEngine(chat({ run: { engine: 'codex', model: 'gpt' } }), ENGINES)).toBe('Codex')
  expect(reportedEngine(chat({}), ENGINES)).toBe('Claude Code')
  expect(reportedEngine(chat({ engine: 'acp-mine' }), ENGINES)).toBe('another ACP agent')
  expect(reportedEngine(undefined, ENGINES)).toBe('Claude Code, Codex, another ACP agent')
  expect(reportedEngine(undefined, [])).toBeUndefined()
})

test('the desktop app reports its macOS version; a browser off macOS reports none', async () => {
  window.kothar = { macosVersion: '15.5' } as Window['kothar']
  expect(await macosVersion()).toBe('15.5')
  delete window.kothar
  expect(await macosVersion()).toBeUndefined()
})

test('opening the form sends nothing from the chat: no text, paths, drafts or names', async () => {
  const open = vi.spyOn(window, 'open').mockImplementation(() => null)
  window.kothar = { macosVersion: '15.5' } as Window['kothar']
  await openIssue('bug', chat({}), ENGINES)
  delete window.kothar
  const url = new URL(open.mock.calls[0]![0] as string)
  expect([...url.searchParams.keys()].sort()).toEqual(['engine', 'macos', 'template'])
  for (const secret of ['Website', 'sam', 'secret', 'sk-123', 'half', 'Acme']) expect(url.href).not.toContain(secret)
  expect(open.mock.calls[0]![1]).toBe('_blank')
  open.mockRestore()
})

test('Report a bug and Request a feature are in the menu, with no keys of their own', () => {
  reloadShortcuts()
  for (const id of ['reportBug', 'requestFeature']) {
    const action = shortcutActions().find((a) => a.id === id)!
    expect(action.menu).toBe(true)
    expect(action.defaultKeys).toBeNull()
  }
})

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

function renderPalette(openIssueSpy: (kind: string) => void, closed: number[]) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <SearchPalette
            open
            close={() => closed.push(1)}
            chats={[chat({})]}
            selectedId="web"
            connected={false}
            send={() => {}}
            select={() => {}}
            openIssue={openIssueSpy}
          />
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const input = () => document.querySelector('input[aria-label="Search"]') as HTMLInputElement
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)
const type = (value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
const key = (k: string) => act(() => void input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))

test('the palette offers Report a bug and Request a feature for their words, and Enter opens the form', () => {
  const opened: string[] = []
  const closed: number[] = []
  renderPalette((kind) => opened.push(kind), closed)
  type('report a bug')
  expect(options()[0]).toContain('Report a bug…')
  key('Enter')
  expect(opened).toEqual(['bug'])
  expect(closed).toHaveLength(1)
  type('feature')
  expect(options()[0]).toContain('Request a feature…')
  key('Enter')
  expect(opened).toEqual(['bug', 'feature'])
  type('feedback')
  expect(options().slice(0, 2).map((o) => o?.slice(0, 12))).toEqual(['Report a bug', 'Request a fe'])
  type('website')
  expect(options().join()).not.toContain('Opens a form on GitHub')
})
