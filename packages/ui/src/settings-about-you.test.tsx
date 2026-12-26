// @vitest-environment jsdom
// Settings → Agents → About you: the global AGENTS.md (the Context tab's About you and your rules), edited outside a chat.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { GLOBAL_CONTEXT, type ClientMessage, type ContextItem, type WorkFolder } from '@kothar/core/shared'
import { ABOUT_YOU, ABOUT_YOU_UNREADABLE, ABOUT_YOU_WAITING, AGENTS_SAVE_MS, aboutYouOf } from './context-panel.tsx'
import { SettingsDialog } from './settings.tsx'
import { searchSettings, settingsIndex } from './settings/search-index.ts'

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
  localStorage.clear()
})

const workFolder: WorkFolder = { defaultPath: '/garage/work', canSandbox: true }
const global: ContextItem = { section: 'agents', path: '/garage/AGENTS.md', from: GLOBAL_CONTEXT, text: 'I use pnpm.', tokens: 3 }

function show(aboutYou: ContextItem | undefined, sent: ClientMessage[] = [], connected = true, linked: ContextItem[] = []) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsDialog
              open
              page="agents"
              openPage={() => {}}
              close={() => {}}
              engines={[]}
              accounts={[]}
              extensions={[]}
              modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
              workFolder={workFolder}
              chooseWorkFolder={() => {}}
              aboutYou={aboutYou}
              linked={linked}
              connected={connected}
              send={(m) => void (m.type !== 'toolCost.get' && sent.push(m))}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return sent
}

const box = () => document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${ABOUT_YOU}"]`)

test('About you heads the Agents page with the global AGENTS.md, and saves to it as you type', () => {
  const sent = show(global)
  const section = document.getElementById('section-about-you')!
  expect(section.textContent).toContain('About you')
  expect(box()!.value).toBe('I use pnpm.')
  vi.useFakeTimers()
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), 'I use pnpm.\nNever merge.')
    box()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => vi.advanceTimersByTime(AGENTS_SAVE_MS))
  vi.useRealTimers()
  expect(sent.at(-1)).toEqual({ type: 'instructions.write', text: 'I use pnpm.\nNever merge.', base: 'I use pnpm.', requestId: expect.any(String) })
})

test('waits for Kothar before it has it, and is read-only offline', () => {
  show(undefined)
  expect(box()).toBeNull()
  expect(document.getElementById('section-about-you')!.textContent).toContain(ABOUT_YOU_WAITING)
  show(global, [], false)
  expect(box()!.readOnly).toBe(true)
})

test('says so instead of showing an empty box while the file can’t be read, and shows it once it can', () => {
  const sent = show({ ...global, text: '', unreadable: true })
  expect(box()).toBeNull()
  const section = document.getElementById('section-about-you')!
  expect(section.textContent).toContain(ABOUT_YOU_UNREADABLE)
  expect(section.textContent).toContain('/garage/AGENTS.md')
  expect(sent).toEqual([])
  show(global)
  expect(box()!.value).toBe('I use pnpm.')
})

test('finds the global AGENTS.md among a chat’s items, not a linked file or the space’s', () => {
  const linked: ContextItem = { ...global, path: '/Users/me/.claude/CLAUDE.md', linked: true }
  const own: ContextItem = { ...global, path: '/s/AGENTS.md', from: 'c1' }
  expect(aboutYouOf([linked, own, global])).toBe(global)
  expect(aboutYouOf([linked, own])).toBeUndefined()
  expect(aboutYouOf(undefined)).toBeUndefined()
})

test('search finds it as About you, Global AGENTS.md or Profile', () => {
  const index = settingsIndex({ engines: [], extensions: [], workFolder })
  for (const query of ['About you', 'global agents', 'profile']) {
    expect(searchSettings(index, query, (id) => id).some((r) => r.anchor === 'section-about-you')).toBe(true)
  }
})

// A path's folders carry invisible left-to-right marks (PathLabel).
const wordsOf = (el: Element) => el.textContent!.replaceAll('\u200e', '')

test('files linked from other apps are listed under About you, each with Unlink; none, no list', () => {
  show(global)
  expect(document.querySelector('section[aria-label="Also from your other apps"]')).toBeNull()
  const linked: ContextItem = { section: 'agents', path: '/Users/me/.claude/CLAUDE.md', from: GLOBAL_CONTEXT, linked: true, text: 'Be brief.' }
  const gone: ContextItem = { ...linked, path: '/Users/me/.gemini/GEMINI.md', text: '', missing: true }
  const sent = show(global, [], true, [linked, gone])
  const list = document.querySelector('section[aria-label="Also from your other apps"]')!
  const rows = [...list.querySelectorAll('[data-linked-file]')]
  expect(rows.map(wordsOf)).toEqual(['~/.claude/CLAUDE.mdUnlink', '~/.gemini/GEMINI.mdNot foundUnlink'])
  act(() => rows[0]!.querySelector('button')!.click())
  expect(sent.at(-1)).toEqual({ type: 'instructions.unlink', path: '/Users/me/.claude/CLAUDE.md' })
})

test('a linked file that’s there but can’t be read says so on its row, and keeps Unlink', () => {
  const linked: ContextItem = { section: 'agents', path: '/Users/me/.claude/CLAUDE.md', from: GLOBAL_CONTEXT, linked: true, text: '', unreadable: true }
  show(global, [], true, [linked, { ...linked, path: '/Users/me/.gemini/GEMINI.md', text: 'Be brief.', unreadable: undefined }])
  const rows = [...document.querySelectorAll('[data-linked-file]')]
  expect(rows.map(wordsOf)).toEqual([
    "~/.claude/CLAUDE.mdUnlinkKothar can't read this file just now. Agents work without it until it can.",
    '~/.gemini/GEMINI.mdUnlink',
  ])
})

test('says About you once, and the box is prose in the body font, not code', () => {
  show(global)
  const section = document.getElementById('section-about-you')!
  expect(section.textContent!.match(/About you/g)).toHaveLength(1)
  expect(box()!.className).not.toContain('font-mono')
  expect(box()!.className).toContain('font-sans')
})
