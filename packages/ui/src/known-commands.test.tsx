// @vitest-environment jsdom
// Other agents' slash commands in the message box: two letters list them under the skills with Kothar's way, and
// picking one does that thing instead of sending the command to the model.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ComposerToggleInfo } from '@kothar/core/shared'
import { Composer, knownCommands } from './chat/composer.tsx'
import { KNOWN_COMMANDS } from './chat/known-commands.ts'
import { useProvideSlashSkills, type SlashSkill, type SlashSkills } from './chat/slash-skills.tsx'
import { SettingsLinkContext } from './extension-links.ts'
import { SETTINGS_PAGE_LIST } from './settings/page-list.ts'
import { useShortcuts } from './shortcuts.ts'
import type { ChatView, modelMenu } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// The box loads the commands the first time a / is typed; here they're in before the first test.
beforeAll(() => knownCommands.start())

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
})

const MENU = { value: undefined, choices: [], levels: [], thinking: undefined, runnable: true } as unknown as ReturnType<typeof modelMenu>
const CHAT = { id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle', items: [], draft: '', queue: [] } as unknown as ChatView
const PLAN: ComposerToggleInfo = { extension: 'plan', id: 'plan-first', label: 'Plan first', on: false, command: 'plan' } as ComposerToggleInfo
const USAGE: SlashSkill[] = [{ name: 'usage', description: "Your plan's usage limits" }]

function Provide({ value }: { value: SlashSkills }) {
  useProvideSlashSkills(value)
  return null
}

// The app's handlers for the keys the commands press, as main.tsx has them.
const ran: string[] = []
function Keys() {
  useShortcuts(Object.fromEntries(['search', 'shortcuts', 'settings', 'reportBug'].map((id) => [id, () => ran.push(id)])))
  return null
}

type Props = Partial<Parameters<typeof Composer>[0]>
function renderComposer(skills: SlashSkill[] = [], more: Props = {}) {
  const submit = vi.fn((_text: string, _steer?: boolean, _modes?: string[]) => true)
  const sent: ClientMessage[] = []
  const settings = vi.fn()
  const draw = (props: Props) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <MotionConfig transition={{ duration: 0 }}>
            <Tooltip.Provider>
              <SettingsLinkContext.Provider value={settings}>
                <Provide value={{ skills }} />
                <Keys />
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
                  toggles={[PLAN]}
                  send={(m) => sent.push(m)}
                  commands={USAGE}
                  {...props}
                />
              </SettingsLinkContext.Provider>
            </Tooltip.Provider>
          </MotionConfig>
        </LazyMotion>,
      ),
    )
  draw(more)
  return { submit, sent, settings, draw }
}

const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!
const rows = () => [...container.querySelectorAll('[role="listbox"] [role="option"]')].map((o) => o.textContent)
function type(text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box().setSelectionRange(text.length, text.length)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (key: string, more: KeyboardEventInit = {}) => act(() => void box().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })))
const IN_PLAN = ['plan\nplan-first']
const PLAN_ON = { type: 'extension.toggle', chatId: 'c1', extension: 'plan', toggle: 'plan-first', on: true }

test('a bare / lists the chat’s modes by their own command, in name order with the rest; none while the mode isn’t offered', () => {
  const skills = [{ name: 'pdf', description: 'PDFs' }, { name: 'release', description: 'Ship it' }]
  const { draw, sent } = renderComposer(skills)
  type('/')
  expect(rows()).toEqual(['/pdfPDFs', '/planPlan first, for your next message', '/releaseShip it', "/usageYour plan's usage limits"])
  type('/p')
  expect(rows()).toEqual(['/pdfPDFs', '/planPlan first, for your next message'])
  // Any extension's mode, by the command it names; one without a command isn't listed.
  draw({ toggles: [{ ...PLAN, extension: 'other', id: 'deep', label: 'Deep research', command: 'research' }, { ...PLAN, command: undefined }] })
  type('/')
  expect(rows()).toEqual(['/pdfPDFs', '/releaseShip it', '/researchDeep research, for your next message', "/usageYour plan's usage limits"])
  type('/research')
  press('Enter')
  expect(sent).toEqual([{ type: 'extension.toggle', chatId: 'c1', extension: 'other', toggle: 'deep', on: true }])
})

test('one letter lists no other agent’s commands; two list those that start with them, after the skills', () => {
  renderComposer([{ name: 'compare', description: 'Compare two files' }])
  type('/c')
  expect(rows()).toEqual(['/compareCompare two files'])
  type('/co')
  expect(rows()).toEqual([
    '/compareCompare two files',
    '/costWhat you’ve used',
    '/contextTools and context, in Settings',
    '/configSettings',
    '/compactNot needed: Kothar does this for you',
  ])
})

test('Enter on a command does Kothar’s thing instead of sending it', () => {
  const { submit, sent } = renderComposer()
  type('/plan')
  expect(rows()).toEqual(['/planPlan first, for your next message'])
  press('Enter')
  expect(sent).toEqual([PLAN_ON])
  expect(box().value).toBe('')
  expect(submit).not.toHaveBeenCalled()
})

test('/clear, /new and /compact say why Kothar doesn’t need them, and Enter only empties the box', () => {
  const { submit } = renderComposer()
  for (const [typed, line] of [
    ['/clear', 'Not needed: a chat never fills up'],
    ['/new', 'Not needed: a chat never fills up'],
    ['/compact', 'Not needed: Kothar does this for you'],
  ] as const) {
    type(typed)
    expect(rows()).toEqual([typed + line])
    press('Enter')
    expect(box().value).toBe('')
  }
  expect(submit).not.toHaveBeenCalled()
})

test('a matching skill always comes first, even with the command typed whole', () => {
  const { submit, sent } = renderComposer([{ name: 'new-feature', description: 'Start a feature branch' }, { name: 'planets', description: 'Space facts' }])
  type('/new')
  expect(rows()[0]).toBe('/new-featureStart a feature branch')
  press('Enter')
  expect(box().value).toBe('/new-feature ')
  type('/plan')
  expect(rows()).toEqual(['/planetsSpace facts', '/planPlan first, for your next message'])
  press('Enter')
  expect(box().value).toBe('/planets ')
  expect([submit.mock.calls, sent]).toEqual([[], []])
})

test('a skill of the same name wins: it’s the one listed, and the text goes as typed', () => {
  const { submit, sent } = renderComposer([{ name: 'plan', description: 'My own planner' }, { name: 'review', description: 'My review' }])
  type('/review')
  expect(rows()).toEqual(['/reviewMy review'])
  type('/plan fix the login page')
  press('Enter')
  expect(sent).toEqual([])
  expect(submit).toHaveBeenCalledWith('/plan fix the login page', false)
})

test('/plan with a message after it sends the message in Plan', () => {
  const { submit, sent } = renderComposer()
  type('/plan fix the login page\nand its tests')
  press('Enter')
  expect(submit.mock.calls).toEqual([['fix the login page\nand its tests', false, IN_PLAN]])
  // The chat's to pick, as it sends (chat.tsx): one that can't go yet leaves nothing picked.
  expect(sent).toEqual([])
  expect(box().value).toBe('')
})

test('/plan with a message waits in the box until the chat’s modes are in', () => {
  // The modes shown are the last chat's, where Plan was on: that says nothing about this one.
  const { submit, sent, draw } = renderComposer([], { togglesStale: true, toggles: [{ ...PLAN, on: true }] })
  type('/plan fix it')
  press('Enter')
  expect([submit.mock.calls, sent, box().value]).toEqual([[], [], '/plan fix it'])
  draw({ toggles: [PLAN] })
  press('Enter')
  expect([submit.mock.calls, box().value]).toEqual([[['fix it', false, IN_PLAN]], ''])
})

test('a command sent by itself, with a space after it, runs too; one with words after it, or closed with Esc, goes as typed', () => {
  const { submit, settings } = renderComposer()
  type('/mcp ')
  expect(rows()).toEqual([])
  press('Enter')
  expect(settings).toHaveBeenCalledWith('mcp-servers')
  expect([submit.mock.calls, box().value]).toEqual([[], ''])
  type('/config is missing on the server')
  press('Enter')
  expect(submit).toHaveBeenLastCalledWith('/config is missing on the server', false)
  type('/memory')
  press('Escape')
  press('Enter')
  expect(submit).toHaveBeenLastCalledWith('/memory', false)
})

test('⌘Enter on a command while a turn runs does the command, and never offers to stop the turn', () => {
  const interrupt = vi.fn()
  const { submit, settings } = renderComposer([], { chat: { ...CHAT, status: 'running' } as typeof CHAT, canQueue: true, interrupt })
  type('/mcp')
  press('Enter', { metaKey: true })
  expect(settings).toHaveBeenCalledWith('mcp-servers')
  expect([submit.mock.calls, interrupt.mock.calls]).toEqual([[], []])
})

test('/model says to wait while a reply runs, rather than going to the model', () => {
  const { submit } = renderComposer([], { menu: { ...MENU, value: 'fake:one' } as typeof MENU, canChange: false })
  type('/model')
  expect(rows()).toEqual(['/modelYou can switch when this reply ends'])
  press('Enter')
  expect([submit.mock.calls, box().value]).toEqual([[], ''])
})

test('/cost runs /usage, or opens Usage while files are attached; /init puts a prompt in the box to read and send', () => {
  const { submit, settings, draw } = renderComposer()
  type('/cost')
  press('Enter')
  expect(submit.mock.calls).toEqual([['/usage']])
  draw({ pending: [{ id: 'a', name: 'a.txt' }] as unknown as Props['pending'] })
  type('/cost')
  press('Enter')
  expect(settings).toHaveBeenCalledWith('usage')
  draw({})
  type('/init')
  press('Enter')
  expect(box().value).toMatch(/^Look through this folder and write an AGENTS\.md/)
  expect(submit).toHaveBeenCalledTimes(1)
})

test('/resume, /help, /config and /bug press the app’s own keys', () => {
  ran.length = 0
  renderComposer()
  for (const typed of ['/resume', '/help', '/config', '/bug']) {
    type(typed)
    press('Enter')
  }
  expect(ran).toEqual(['search', 'shortcuts', 'settings', 'reportBug'])
})

test('a subagent’s chat lists no folders of its own, and without Plan /plan is only text', () => {
  const { submit } = renderComposer([], { chat: { ...CHAT, parentId: 'p' } as typeof CHAT, toggles: undefined })
  type('/add')
  expect(rows()).toEqual([])
  type('/plan it')
  press('Enter')
  expect(submit).toHaveBeenCalledWith('/plan it', false)
})

test('every command has a line, a prompt when it fills the box, and a page Settings has', () => {
  const pages = SETTINGS_PAGE_LIST.map((page) => page.id)
  expect(new Set(KNOWN_COMMANDS.map((c) => c.name)).size).toBe(KNOWN_COMMANDS.length)
  for (const { name, description, action, page, prompt } of KNOWN_COMMANDS) {
    expect(description, name).toBeTruthy()
    expect(!!prompt, name).toBe(action === 'fill')
    if (action === 'settings') expect(pages, name).toContain(page)
  }
})
