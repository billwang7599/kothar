// @vitest-environment jsdom
// Show token counts: off by default, so no ≈count shows in the Context tab or Settings; one setting, switched in
// Settings → Appearance or the Context tab's ⋯ menu. On, each thing is counted once.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ContextItem, ToolCost, WorkFolder } from '@kothar/core/shared'
import { EDIT_IN_PLACE_WARNING, PanelBody, sectionTotal } from './context-panel.tsx'
import type { ChatView } from './state.ts'
import { receiveToolCost, Tokens } from './settings/tool-cost.tsx'
import { reloadTokenCounts, showTokenCounts, useTokenCountsShown } from './token-counts.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  localStorage.clear()
  reloadTokenCounts()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  localStorage.clear()
  reloadTokenCounts()
})

const chat: ChatView = {
  id: 'c1',
  name: 'cs343 concurrency',
  folders: ['/p/csc343 concurrency'],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  workDir: '/garage/work/8bf93e84',
}
const workFolder: WorkFolder = { defaultPath: '/garage/work', canSandbox: true }
const own: ContextItem = { section: 'agents', path: '/garage/chats/c1/AGENTS.md', from: 'c1', enabled: true, text: 'Check the slides first.', tokens: 66 }
const folder: ContextItem = {
  section: 'folders',
  path: '/p/csc343 concurrency',
  from: 'c1',
  enabled: true,
  text: '',
  mode: 'edit',
  tokens: 2200,
  instructions: [{ name: 'AGENTS.md', path: '/p/csc343 concurrency/AGENTS.md', text: 'Rules', enabled: true, tokens: 2200 }],
}
const cost: ToolCost = {
  chat: { id: 'c1', name: 'cs343 concurrency', engine: 'fake', engineName: 'Fake' },
  tokens: 10_000,
  sections: [{ id: 'context', source: 'context', label: 'Instructions', tokens: 4000, items: [] }],
  declared: {},
}

function show(items: ContextItem[] = [own, folder]) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <PanelBody chatId="c1" items={items} chats={[chat]} workFolder={workFolder} readOnly={false} connected send={() => {}} tab="context" />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  act(() => receiveToolCost({ type: 'toolCost', for: 'c1', cost }))
}
const counts = () => [...container.querySelectorAll('[data-tokens]')].map((el) => el.textContent)

test('off by default: no ≈count anywhere in the Context tab, and no empty slot kept for one', () => {
  show()
  expect(counts()).toEqual([])
  expect(container.textContent).not.toContain('≈')
  expect(container.querySelector('.w-44')).toBeNull()
  // The rest still shows: the sections and what every message starts with.
  expect(container.querySelector('[data-context-section="every-message"]')!.textContent).toContain('Kothar’s rules')
})

test('on, each thing is counted once: a section with one counted item adds no total of its own', () => {
  showTokenCounts(true)
  show()
  // The tab's total, the card's own, the folder's own; no "Your instructions ≈66" or "Folders ≈2.2k" above them.
  const header = (id: string) => container.querySelector(`[data-context-section="${id}"] > div`)!
  expect(header('instructions').querySelector('[data-tokens]')).toBeNull()
  expect(header('paths').querySelector('[data-tokens]')).toBeNull()
  expect(counts().slice(0, 3)).toEqual(['≈10k', '≈66', '≈2.2k'])
})

test('the section rule: a total only with two or more counted items', () => {
  const item = (path: string, tokens: number, enabled = true): ContextItem => ({ section: 'files', path, from: 'c1', enabled, text: '', tokens })
  expect(sectionTotal([item('/a', 10)])).toBeUndefined()
  expect(sectionTotal([item('/a', 10), item('/b', 20, false)])).toBeUndefined()
  expect(sectionTotal([item('/a', 10), item('/b', 20)])).toBe(30)
})

test('the Context tab’s ⋯ menu and Settings switch one setting, kept for the next window', () => {
  let seen: boolean | undefined
  function Probe() {
    seen = useTokenCountsShown()
    return <Tokens tokens={840} />
  }
  act(() => root.render(<Tooltip.Provider><Probe /></Tooltip.Provider>))
  expect(seen).toBe(false)
  expect(container.textContent).toBe('')
  act(() => showTokenCounts(true))
  expect(seen).toBe(true)
  expect(container.textContent).toBe('≈840')
  reloadTokenCounts()
  expect(seen).toBe(true)
})

test('the edit-in-place warning is one short line', () => {
  expect(EDIT_IN_PLACE_WARNING.split(' ').length).toBeLessThanOrEqual(10)
  show()
  expect(container.querySelector('[data-path-row="folders"]')!.textContent).toContain(EDIT_IN_PLACE_WARNING)
})
