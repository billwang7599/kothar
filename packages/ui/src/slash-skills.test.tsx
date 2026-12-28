// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatStatus, ExtensionInfo } from '@kothar/core/shared'
import { Composer } from './chat/composer.tsx'
import { matchingSkills, slashQuery, slashSkillsOf, useProvideSlashSkills, withSkill, type SlashSkills } from './chat/slash-skills.tsx'
import type { ChatView, modelMenu } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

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
const chat = (status: ChatStatus): ChatView =>
  ({ id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status, items: [], draft: '', queue: [] }) as unknown as ChatView

const SKILLS = [
  { name: 'release-notes', description: 'Write release notes from merged pull requests' },
  { name: 'code-review', description: 'Review a diff for bugs' },
  { name: 'pdf', description: 'Read and fill PDFs' },
]

function Provide({ value }: { value: SlashSkills }) {
  useProvideSlashSkills(value)
  return null
}

function renderComposer({ status = 'idle', steers = false, skills = SKILLS }: { status?: ChatStatus; steers?: boolean; skills?: typeof SKILLS } = {}) {
  const submit = vi.fn((_text: string, _steer?: boolean) => true)
  const browse = vi.fn()
  const busy = status !== 'idle'
  const value = { skills, browse }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Provide value={value} />
            <Composer
              chat={chat(status)}
              connected
              pending={[]}
              unattach={() => {}}
              attach={async () => {}}
              canSend={!busy}
              canQueue={busy}
              canChange={!busy}
              steers={steers}
              questionWaits={false}
              menu={MENU}
              setModel={() => {}}
              stop={() => {}}
              submit={submit}
              interrupt={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return { submit, browse }
}

const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!
const picker = () => container.querySelector('[role="listbox"][aria-label="Skills and commands"]')
const rows = () => [...container.querySelectorAll('[role="listbox"][aria-label="Skills and commands"] [role="option"]')].map((o) => o.textContent)
const selected = () => container.querySelector('[role="option"][aria-selected="true"]')?.textContent
function type(text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box().setSelectionRange(text.length, text.length)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (key: string, more: KeyboardEventInit = {}) =>
  act(() => {
    box().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }))
  })

test('/ at the start opens the skills that are on, with Browse skills… last, and filters as you type', () => {
  renderComposer()
  expect(picker()).toBeNull()
  type('/')
  expect(rows()).toEqual([
    '/code-reviewReview a diff for bugs',
    '/pdfRead and fill PDFs',
    '/release-notesWrite release notes from merged pull requests',
    'Browse skills…',
  ])
  expect(box().hasAttribute('aria-expanded')).toBe(false)
  expect(document.getElementById(box().getAttribute('aria-controls')!)).not.toBeNull()
  expect(box().getAttribute('aria-activedescendant')).toBeTruthy()
  type('/rel')
  expect(rows()).toEqual(['/release-notesWrite release notes from merged pull requests', 'Browse skills…'])
})

test('arrow keys move, Enter picks a skill as a /name token, and the picker closes', () => {
  const { submit } = renderComposer()
  type('/')
  press('ArrowDown')
  expect(selected()).toContain('/pdf')
  press('ArrowUp')
  press('ArrowUp')
  expect(selected()).toBe('Browse skills…')
  press('ArrowDown')
  press('Enter')
  expect(box().value).toBe('/code-review ')
  expect(picker()).toBeNull()
  expect(submit).not.toHaveBeenCalled()
  type('/code-review check the auth change')
  press('Enter')
  expect(submit).toHaveBeenCalledWith('/code-review check the auth change', false)
})

test('Tab picks too, and Browse skills… opens the Marketplace on Skills', () => {
  const { browse } = renderComposer()
  type('/pd')
  press('Tab')
  expect(box().value).toBe('/pdf ')
  type('/')
  press('ArrowUp')
  press('Enter')
  expect(browse).toHaveBeenCalled()
})

test('Esc closes it and leaves the text; typing on opens it again', () => {
  renderComposer()
  type('/re')
  press('Escape')
  expect(picker()).toBeNull()
  expect(box().value).toBe('/re')
  type('/rel')
  expect(picker()).not.toBeNull()
})

test('ordinary text is never taken over: paths, unknown names, and / anywhere but the start send as typed', () => {
  const { submit } = renderComposer()
  for (const text of ['/usr/bin/env node', '/nothing-like-it', 'see /pdf', 'Fix /etc/hosts']) {
    type(text)
    expect(picker(), text).toBeNull()
    press('Enter')
    expect(submit).toHaveBeenLastCalledWith(text, false)
  }
})

test('with no skills (the Skills extension off) / is just a slash', () => {
  const { submit } = renderComposer({ skills: [] })
  type('/')
  expect(picker()).toBeNull()
  press('Enter')
  expect(submit).toHaveBeenCalledWith('/', false)
})

test('while a turn runs, a picked skill steers with Enter and queues with Option+Enter like any message', () => {
  const { submit } = renderComposer({ status: 'running', steers: true })
  type('/rel')
  press('Enter')
  expect(box().value).toBe('/release-notes ')
  type('/release-notes for v0.4')
  press('Enter')
  expect(submit).toHaveBeenLastCalledWith('/release-notes for v0.4', true)
  type('/pd')
  press('Enter', { altKey: true })
  expect(submit).toHaveBeenLastCalledWith('/pd', false)
})

test('the helpers: the query only in the first word, matches by prefix first, and the token replaces what was typed', () => {
  expect(slashQuery('/re', 3)).toBe('re')
  expect(slashQuery('/re more', 3)).toBe('re')
  expect(slashQuery('/re more', 8)).toBeUndefined()
  expect(slashQuery('/usr/bin', 4)).toBeUndefined()
  expect(slashQuery('x /re', 5)).toBeUndefined()
  expect(matchingSkills(SKILLS, 'e').map((s) => s.name)).toEqual(['code-review', 'release-notes'])
  expect(matchingSkills(SKILLS, 're').map((s) => s.name)).toEqual(['release-notes', 'code-review'])
  expect(withSkill('/re keep this', 'release-notes')).toEqual({ value: '/release-notes keep this', caret: 15 })
})

test('offers only skills that are on, from running extensions filling the Skills tab', () => {
  const info = (enabled: boolean): ExtensionInfo => ({
    id: 'skills',
    name: 'Skills',
    description: '',
    enabled,
    settings: [],
    values: {},
    market: {
      kind: 'skill',
      ...(enabled && {
        items: [
          { id: 'pdf', name: 'pdf', description: 'PDFs', installed: true },
          { id: 'docx', name: 'docx', installed: true, off: true },
          { id: 'listed', name: 'Listed', installed: false },
        ],
      }),
    },
  })
  expect(slashSkillsOf([info(true)])).toEqual([{ name: 'pdf', description: 'PDFs' }])
  expect(slashSkillsOf([info(false)])).toEqual([])
})

test('the / list is a solid tray growing out of the box’s top edge, not a see-through menu floating over the chat', () => {
  renderComposer()
  type('/')
  const tray = picker() as HTMLElement
  const sheet = container.querySelector('[data-hairline="outline"]') as HTMLElement
  // Outside the bordered box, right before it, and under it: the box's top edge covers the tray's tucked-in bottom.
  expect(sheet.contains(tray)).toBe(false)
  expect(tray.nextElementSibling).toBe(sheet)
  expect(tray.parentElement!.className).toContain('relative')
  expect(sheet.className).toMatch(/\brelative\b/)
  expect(sheet.className).toMatch(/\bz-1\b/)
  expect(tray.className).toMatch(/\bz-0\b/)
  expect(tray.className).toContain('-mb-12')
  // The box's full width and radius, open at the bottom where it meets the box.
  expect(tray.className).toContain('inset-x-0')
  expect(tray.className).toContain('rounded-t-xl')
  expect(tray.className).toContain('border-b-0')
  // Its own solid lifted sheet, never the see-through blurred material.
  expect(tray.className).toMatch(/\bbg-elevated\b/)
  expect(tray.className).not.toMatch(/\bmaterial\b/)
  // Grows out of the edge (styles.css), which Reduce Motion turns into a fade.
  expect(tray.className).toContain('slash-tray')
})

test('a long name is cut with its whole in a tooltip, and leaves the description room', () => {
  renderComposer({ skills: [{ name: 'payments-platform-staging-us-east-1-internal-gateway-smoke-tests', description: 'Check the gateway' }] })
  type('/')
  const row = container.querySelector('[role="listbox"][aria-label="Skills and commands"] [role="option"]')!
  const [name, description] = [...row.querySelectorAll('[data-text="preview"]')]
  expect(name!.textContent).toBe('/payments-platform-staging-us-east-1-internal-gateway-smoke-tests')
  expect(name!.closest('[data-hint-cut]')).not.toBeNull()
  expect(name!.parentElement!.closest('.shrink-0')!.className).toContain('max-w-[60%]')
  expect(description!.textContent).toBe('Check the gateway')
})
