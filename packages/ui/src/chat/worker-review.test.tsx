// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage, WorkerBranch } from '@kothar/core/shared'
import type { ChatView, Item } from '../state.ts'
import { ItemView } from './transcript-items.tsx'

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

const branch = (change: Partial<WorkerBranch> = {}): WorkerBranch => ({
  name: 'Fix the bug',
  createdAt: '2026-11-26T00:00:00.000Z',
  state: 'review',
  repos: [{ folder: '/repo', path: '/work/s1/workers/w1/repo', branch: 'kothar-worker/app/w1-fix', base: 'abc', into: 'kothar/app' }],
  changes: [{ folder: '/repo', files: 3, added: 12, removed: 4, uncommitted: 1, commits: 2 }],
  ...change,
})

const chatOf = (workerBranches?: Record<string, WorkerBranch>): ChatView => ({
  id: 's1',
  name: 'App',
  folders: ['/repo'],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...(workerBranches && { workerBranches }),
})

const report: Item = { kind: 'report', chatId: 'w1', name: 'Fix the bug', text: 'Fixed it', entry: 3 }

function render(chat: ChatView, send: (m: ClientMessage) => void) {
  act(() =>
    root.render(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={domAnimation}>
          <Tooltip.Provider>
            <ItemView item={report} chat={chat} connected send={send} />
          </Tooltip.Provider>
        </LazyMotion>
      </MotionConfig>,
    ),
  )
}

const bar = () => container.querySelector('[data-worker-review]')
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)

test("shows a subagent's changes under its report and sends Merge, Squash and Keep for its space", () => {
  const sent: ClientMessage[] = []
  render(chatOf({ w1: branch() }), (m) => sent.push(m))
  expect(bar()!.getAttribute('aria-label')).toBe('Fix the bug’s changes, waiting for your review')
  expect(bar()!.textContent).toContain('Waiting for your review: Changed 3 files (+12 −4) in its own worktree, 1 not committed yet.')
  // No commits, branches or paths: what the user reads is plain.
  expect(bar()!.textContent).not.toMatch(/commits?\b|kothar-worker|\/repo/)
  act(() => button('Squash')!.click())
  expect(sent).toEqual([{ type: 'worker.review', chatId: 's1', workerId: 'w1', action: 'squash' }])
  // Busy until the core answers: no second click.
  expect(button('Squash…')).toBeDefined()
  expect(button('Merge')!.disabled).toBe(true)
})

test('asks before Discard, saying what goes, and a kept branch offers no Keep', () => {
  const sent: ClientMessage[] = []
  render(chatOf({ w1: branch({ state: 'kept' }) }), (m) => sent.push(m))
  expect(button('Keep')).toBeUndefined()
  expect(bar()!.textContent).toContain('Kept for later: ')
  act(() => button('Discard…')!.click())
  expect(sent).toEqual([])
  expect(bar()!.textContent).toContain('Discard 3 files, 1 not committed?')
  act(() => button('Cancel')!.click())
  act(() => button('Discard…')!.click())
  act(() => button('Discard')!.click())
  expect(sent).toEqual([{ type: 'worker.review', chatId: 's1', workerId: 'w1', action: 'discard' }])
})

test('says where work sent for review went, in plain words', () => {
  render(
    chatOf({
      w1: branch({
        changes: [{ folder: '/repo', files: 4, added: 25, removed: 22, uncommitted: 0, commits: 2, head: 'ux/run-checks-top', title: 'Git tab: Run checks at the top', under: 70, unpushed: 0 }],
      }),
    }),
    () => {},
  )
  expect(bar()!.textContent).toContain(
    'Waiting for your review: Changed 4 files (+25 −22). Sent for review as “Git tab: Run checks at the top”, on top of 70 earlier changes still waiting.',
  )
  expect(bar()!.textContent).not.toMatch(/ux\/run-checks-top|commit/)
  // It goes in through that review: Done, not Merge or Squash.
  expect(button('Merge')).toBeUndefined()
  expect(button('Squash')).toBeUndefined()
  expect(button('Done, remove its worktree')!.disabled).toBe(false)
})

test('Done waits while its copy holds work found nowhere else, and Done is what it sends', () => {
  const sent: ClientMessage[] = []
  const change = { folder: '/repo', files: 1, added: 1, removed: 0, commits: 1, head: 'ux/mine' }
  render(chatOf({ w1: branch({ changes: [{ ...change, uncommitted: 0, unpushed: 1 }] }) }), (m) => sent.push(m))
  expect(button('Done, remove its worktree')!.disabled).toBe(true)
  expect(bar()!.textContent).toContain('Some of it isn’t sent yet.')
  render(chatOf({ w1: branch({ changes: [{ ...change, uncommitted: 0, unpushed: 0 }] }) }), (m) => sent.push(m))
  act(() => button('Done, remove its worktree')!.click())
  expect(sent).toEqual([{ type: 'worker.review', chatId: 's1', workerId: 'w1', action: 'done' }])
})

test('commits left on the branch it started on are said, and again before Discard deletes them', () => {
  render(chatOf({ w1: branch({ changes: [{ folder: '/repo', files: 0, added: 0, removed: 0, uncommitted: 0, commits: 0, head: 'abc123', unpushed: 0, leftOnBranch: 2 }] }) }), () => {})
  expect(bar()!.textContent).toContain('Waiting for your review: 2 commits are only on the branch it started on.')
  expect(button('Done, remove its worktree')!.disabled).toBe(false)
  act(() => button('Discard…')!.click())
  expect(bar()!.textContent).toContain('Discard its worktree, with 2 commits found nowhere else?')
})

test("a branch holding others' work offers no Merge or Squash", () => {
  render(chatOf({ w1: branch({ changes: [{ folder: '/repo', files: 1, added: 1, removed: 0, uncommitted: 0, commits: 1, under: 66 }] }) }), () => {})
  expect(bar()!.textContent).toContain('on top of 66 earlier changes that aren’t its own, so it can’t be merged here.')
  expect(button('Merge')).toBeUndefined()
  expect(button('Squash')).toBeUndefined()
  expect(button('Keep')).toBeDefined()
  expect(button('Discard…')).toBeDefined()
})

test("once its copy is gone, the report keeps what it changed, as it said it", () => {
  const summary = ['Changed 2 files (+11 −12). Sent for review as “Quiet cards”.']
  act(() =>
    root.render(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={domAnimation}>
          <Tooltip.Provider>
            <ItemView item={{ ...report, summary }} chat={chatOf()} connected send={() => {}} />
          </Tooltip.Provider>
        </LazyMotion>
      </MotionConfig>,
    ),
  )
  expect(bar()).toBeNull()
  expect(container.querySelector('[data-worker-summary]')!.textContent).toBe(summary[0])
})

test('once its changes are merged, squashed or discarded, the report says so instead of where they waited', () => {
  const summary = ['Changed 1 file in its own worktree.']
  const shown = (reviewed: Extract<Item, { kind: 'report' }>['reviewed']) => {
    act(() =>
      root.render(
        <MotionConfig reducedMotion="always">
          <LazyMotion features={domAnimation}>
            <Tooltip.Provider>
              <ItemView item={{ ...report, summary, reviewed }} chat={chatOf()} connected send={() => {}} />
            </Tooltip.Provider>
          </LazyMotion>
        </MotionConfig>,
      ),
    )
    expect(container.querySelector('[data-worker-summary]')).toBeNull()
    return container.querySelector('[data-worker-reviewed]')!.textContent
  }
  expect(shown({ action: 'merge', into: ['main'] })).toBe('Merged into main')
  expect(shown({ action: 'squash', into: ['main'] })).toBe('Squashed into main')
  expect(shown({ action: 'discard' })).toBe('Discarded')
})

test('shows nothing once the changes are merged or discarded, or while the subagent still runs', () => {
  render(chatOf(), () => {})
  expect(container.querySelector('section[aria-label="Report from subagent Fix the bug"]')).not.toBeNull()
  expect(bar()).toBeNull()
  render(chatOf({ w1: branch({ state: 'working' }) }), () => {})
  expect(bar()).toBeNull()
})
