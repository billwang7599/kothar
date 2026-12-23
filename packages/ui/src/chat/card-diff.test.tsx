// @vitest-environment jsdom
// An edit card drawn away from its step (the Inbox, a subagent's card over the message box) shows the change the
// engine asked to make, folded, with Full input still there. In the chat the step above the card already draws it.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { EditDiff } from '@kothar/core/shared'
import { PermissionPrompt } from './permission.tsx'
import { ItemView } from './transcript-items.tsx'
import type { ChatView, Item, Permission } from '../state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const path = '/code/garden/src/schedule.ts'
const diff: EditDiff = { path, added: 1, removed: 1, hunks: [{ oldStart: 3, newStart: 3, lines: ['-const days = 6', '+const days = 7'] }] }
const permission: Permission = { requestId: 'r1', name: 'Edit', toolKind: 'edit', summary: path, path, input: { file_path: path }, outcome: 'pending' }
const step = (diffs?: EditDiff[]): Item => ({ kind: 'tool', toolId: 't1', name: 'Edit', summary: path, toolKind: 'edit', path, state: 'waiting', output: '', permission, ...(diffs && { diffs }) }) as Item
const chatWith = (items: Item[]): ChatView => ({
  id: 'c1', name: 'garden', folders: ['/code/garden'], files: [], engine: 'fake', archived: false,
  createdAt: '2026-01-01T00:00:00.000Z', status: 'waiting', items, draft: '', queue: [],
})
const draw = (node: React.ReactNode) =>
  act(() =>
    root.render(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={domAnimation}>
          <Tooltip.Provider>{node}</Tooltip.Provider>
        </LazyMotion>
      </MotionConfig>,
    ),
  )
const card = () => host.querySelector('[data-request="r1"]')!

test('apart from its step, an edit card shows the diff it asks to make, and keeps Full input', () => {
  draw(<PermissionPrompt permission={permission} chat={chatWith([step([diff])])} connected send={() => {}} apart />)
  expect(card().textContent).toContain('const days = 7')
  expect(card().textContent).toContain('Full input')
})

test('with no diff from the engine, the card stays as it was', () => {
  draw(<PermissionPrompt permission={permission} chat={chatWith([step()])} connected send={() => {}} apart />)
  expect(card().textContent).not.toContain('const days')
  expect(card().textContent).toContain('Full input')
})

test('in the chat, the step draws the diff above its card once, not the card again', () => {
  const chat = chatWith([step([diff])])
  draw(<ItemView item={chat.items[0]!} chat={chat} connected send={() => {}} />)
  expect(host.textContent!.split('const days = 7')).toHaveLength(2)
  expect(card().textContent).not.toContain('const days = 7')
})
