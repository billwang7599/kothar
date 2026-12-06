// @vitest-environment jsdom
// Show token counts: off by default, so no ≈count shows in the Context tab or Settings; one setting, switched in
// Settings → Appearance or the Context tab's ⋯ menu. On, each thing is counted once.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage, ContextItem, ToolCost, WorkFolder } from '@kothar/core/shared'
import { EDIT_IN_PLACE_WARNING } from './context-panel.tsx'
import { FoldersBody } from './chat/space-folders.tsx'
import type { ChatView } from './state.ts'
import { receiveToolCost, Tokens } from './settings/tool-cost.tsx'
import { receiveTokenCounts, reloadTokenCounts, showTokenCounts, useTokenCountsShown } from './token-counts.ts'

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

function show(items: ContextItem[] = [folder]) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <FoldersBody chat={chat} items={items} chats={[chat]} readOnly={false} connected send={() => {}} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  act(() => receiveToolCost({ type: 'toolCost', for: 'c1', cost }))
}
const counts = () => [...container.querySelectorAll('[data-tokens]')].map((el) => el.textContent)

test('off by default: no ≈count anywhere in the folders panel, and no empty slot kept for one', () => {
  show()
  expect(counts()).toEqual([])
  expect(container.textContent).not.toContain('≈')
  expect(container.querySelector('.w-44')).toBeNull()
  // The rest still shows, the files agents read included.
  expect(container.querySelector('[data-read-files]')!.textContent).toBe('Agents also read AGENTS.md')
})

test('on, a folder shows what its instruction files add, once', () => {
  showTokenCounts(true)
  show()
  expect(counts()).toEqual(['≈2.2k'])
})

test('Settings switches Show token counts, kept for the next window', () => {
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
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Tooltip.Provider>
          <FoldersBody chat={chat} items={[folder]} chats={[chat]} readOnly={false} connected send={() => {}} />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
  expect(container.querySelector('[data-path-row="folders"]')!.textContent).toContain(EDIT_IN_PLACE_WARNING)
})

test('the core keeps Show token counts: the window follows it and sends its own switch there', () => {
  const sent: ClientMessage[] = []
  const workFolder = (showTokens?: true): WorkFolder => ({ defaultPath: '/w', canSandbox: true, ...(showTokens && { showTokens }) })
  localStorage.setItem('kothar.showTokens.moved', 'true')
  receiveTokenCounts({ type: 'workFolder.updated', workFolder: workFolder(true) }, (m) => sent.push(m))
  expect(snapshotNow()).toBe(true)
  receiveTokenCounts({ type: 'workFolder.updated', workFolder: workFolder() }, (m) => sent.push(m))
  expect(snapshotNow()).toBe(false)
  showTokenCounts(true)
  expect(sent).toEqual([{ type: 'tokens.show', shown: true }])
})

test('counts turned on in this window before the core kept the setting are given to the core once', () => {
  const sent: ClientMessage[] = []
  localStorage.setItem('kothar.showTokens', 'true')
  reloadTokenCounts()
  receiveTokenCounts({ type: 'workFolder.updated', workFolder: { defaultPath: '/w', canSandbox: true } }, (m) => sent.push(m))
  expect(sent).toEqual([{ type: 'tokens.show', shown: true }])
  expect(snapshotNow()).toBe(true)
  // Later, the core's off is followed, not overruled.
  receiveTokenCounts({ type: 'workFolder.updated', workFolder: { defaultPath: '/w', canSandbox: true } }, (m) => sent.push(m))
  expect(sent).toHaveLength(1)
  expect(snapshotNow()).toBe(false)
})

let shownNow = false
function snapshotNow() {
  function Probe() {
    shownNow = useTokenCountsShown()
    return null
  }
  act(() => root.render(<Probe />))
  return shownNow
}
