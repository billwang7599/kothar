// @vitest-environment jsdom
// A git folder's card in the Context tab: where agents edit it (Settings → General's pick, or the folder's own), and
// no Mode row or "no git history" warning for it.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage, ContextItem } from '@kothar/core/shared'
import { GitModeRow } from './context-panel.tsx'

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

const item: ContextItem = { section: 'folders', path: '/code/app', from: 'c1', enabled: true, text: '', gitMode: 'folder', mode: 'edit' }

function show(mode: 'folder' | 'worktree', sent: ClientMessage[] = []) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <GitModeRow item={{ ...item, gitMode: mode }} mode={mode} chatId="c1" disabled={false} send={(m) => sent.push(m)} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return sent
}

const select = () => container.querySelector<HTMLButtonElement>('button[aria-label="Where agents edit /code/app"]')!

test('a git folder says where agents edit it and switches to a separate branch for this chat', () => {
  const sent = show('folder')
  expect(container.textContent).toContain('Agents edit')
  expect(select().textContent).toBe('In the folder')
  expect(container.textContent).not.toContain('can’t be undone')
  act(() => select().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const options = [...document.querySelectorAll('[role="option"]')]
  expect(options.map((o) => o.textContent?.replace('✓', ''))).toEqual(['In the folder', 'On a separate branch'])
  act(() => options[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(sent).toEqual([{ type: 'context.gitMode', chatId: 'c1', path: '/code/app', mode: 'worktree' }])
})

test('a git folder on a separate branch shows that pick', () => {
  show('worktree')
  expect(select().textContent).toBe('On a separate branch')
})
