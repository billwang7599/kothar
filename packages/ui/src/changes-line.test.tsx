// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { DiffView as LateDiffView } from './chat/changes-line.tsx'
import type { ChangeItem, ChatEntry, ClientMessage } from '@kothar/core/shared'
import { ChangesLine, changesDiffed, resetChangesLine, summaryOf, totalsOf, wholeOf, type ChangeTargets } from './chat/changes-line.tsx'
import { foldSteps, itemsOf, type Item } from './state.ts'

// The changes line's diff view loads late (changes-line.tsx); its tests draw it with its code already in.
beforeAll(async () => void (await LateDiffView.late.start()))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  resetChangesLine()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const file = (label: string, more: Partial<ChangeItem> = {}): ChangeItem => ({ kind: 'file', label, path: `/repo/${label}`, added: 3, removed: 1, diff: 0, ...more })
const note: ChangeItem = { kind: 'note', label: 'Release checklist', detail: 'new', extension: 'notes', panel: 'notes', action: { name: 'open', value: 'rc' } }
const rule: ChangeItem = { kind: 'rule', label: 'Remembered: tabs, not spaces', extension: 'memory', view: { id: 'remembered', key: 't1' } }
const on: ChangeTargets = { names: { notes: 'Notes', memory: 'Memory' }, on: ['notes', 'memory'], panels: ['notes/notes'] }

type Shown = { sent: ClientMessage[]; opened: [string, string, unknown][] }
function show(items: ChangeItem[], targets: ChangeTargets = on, shown: Shown = { sent: [], opened: [] }) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>
            <ChangesLine
              chatId="c"
              changeKey="k1"
              items={items}
              targets={targets}
              connected
              send={(m) => shown.sent.push(m)}
              openPanel={(extension, panel, action) => shown.opened.push([extension, panel, action])}
              noteViews={[]}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return shown
}

const line = () => container.querySelector<HTMLButtonElement>('[data-changes-button]')!
const rows = () => [...container.querySelectorAll<HTMLElement>('[data-change-row]')]
const press = (el: Element, key: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))

test('the line counts kinds in order and totals the lines', () => {
  const items = [file('README.md'), file('docs/setup.md', { added: 28, removed: 0, state: 'new' }), note, rule]
  expect(summaryOf(items)).toBe('2 files · 1 note · 1 rule changed')
  expect(summaryOf([{ ...rule, count: 3 }])).toBe('3 rules changed')
  expect(summaryOf([{ kind: 'entry', plural: 'entries', label: 'x', count: 2 }])).toBe('2 entries changed')
  expect(totalsOf(items)).toEqual({ added: 31, removed: 1 })
  expect(totalsOf([note])).toBeUndefined()
  // A file whose lines weren't counted (a turn that changed a great deal): no total, as it would be too low.
  expect(totalsOf([file('a.ts'), { kind: 'file', label: 'b.ts', path: '/repo/b.ts', diff: 1 }])).toBeUndefined()
  // Nor with one that couldn't be read; a binary has no lines to miss.
  expect(totalsOf([file('a.ts'), { kind: 'file', label: 'b.ts', path: '/repo/b.ts' }])).toBeUndefined()
  expect(totalsOf([file('a.ts'), { kind: 'file', label: 'b.png', path: '/repo/b.png', binary: true }])).toBeDefined()
  expect(wholeOf(file('src/pager.ts'))).toBe('Edited pager.ts')
  expect(wholeOf(file('n.ts', { state: 'new' }))).toBe('New file n.ts')
  expect(wholeOf(note)).toBe('New note: Release checklist')
})

test('rests folded, opens on click with rows grouped by kind, and Esc folds back to the line', () => {
  show([file('README.md'), file('docs/setup.md', { state: 'new', diff: 1 }), note])
  expect(line().textContent).toContain('2 files · 1 note changed')
  expect(line().getAttribute('aria-expanded')).toBe('false')
  expect(container.querySelector('[data-changes-list]')).toBeNull()
  act(() => line().click())
  expect(line().getAttribute('aria-expanded')).toBe('true')
  expect(rows().map((r) => r.dataset.changeRow)).toEqual(['file', 'file', 'open'])
  expect(rows()[1]!.textContent).toContain('setup.md')
  expect(rows()[1]!.textContent).toContain('docs/')
  expect(rows()[1]!.textContent).toContain('new')
  // A hairline between the files and the note.
  expect(container.querySelectorAll('[data-changes-list] > .border-t')).toHaveLength(1)
  // ↓ moves between rows; Esc folds and puts focus on the line.
  act(() => rows()[0]!.focus())
  press(rows()[0]!, 'ArrowDown')
  expect(document.activeElement).toBe(rows()[1])
  press(rows()[1]!, 'Escape')
  expect(line().getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(line())
  // Reduce Motion is on here: the fold is gone at once.
  expect(container.querySelector('[data-changes-list]')).toBeNull()
})

test('a file row asks for its diff in the click and draws it when it comes; it stays open across a redraw', () => {
  const shown = show([file('a.ts'), file('b.ts', { diff: 1 })])
  act(() => line().click())
  act(() => rows()[1]!.click())
  expect(shown.sent).toEqual([{ type: 'changes.diff', id: expect.any(Number), chatId: 'c', key: 'k1', diff: 1, name: 'b.ts' }])
  expect(container.textContent).toContain('Loading')
  const sent = shown.sent[0] as Extract<ClientMessage, { type: 'changes.diff' }>
  act(() => changesDiffed({ type: 'changes.diffed', id: sent.id, chatId: 'c', key: 'k1', diff: 1, patch: 'diff --git a/b.ts b/b.ts\n--- a/b.ts\n+++ b/b.ts\n@@ -1,1 +1,1 @@\n-old line\n+new line\n' }))
  expect(container.textContent).toContain('new line')
  expect(container.textContent).toContain('Open file')
  // Unmounted and drawn again (scrolled away and back): still open, and not asked for twice.
  act(() => root.render(<></>))
  show([file('a.ts'), file('b.ts', { diff: 1 })], on, shown)
  expect(container.textContent).toContain('new line')
  expect(shown.sent).toHaveLength(1)
})

test('a file with no kept copy says why instead of a diff', () => {
  const none = { added: undefined, removed: undefined, diff: undefined }
  show([file('logo.png', { binary: true, ...none }), file('locked.ts', none)])
  act(() => line().click())
  expect(rows()[0]!.textContent).toContain('changed')
  act(() => rows()[0]!.click())
  expect(container.textContent).toContain('A binary file')
  // One that couldn't be read never had a diff, so it isn't said to be gone.
  act(() => rows()[1]!.click())
  expect(container.textContent).toContain('No diff kept')
})

test('a lone changed file with no counts says Edited and nothing of its lines', () => {
  show([file('slow.ts', { added: undefined, removed: undefined, diff: undefined, by: 'command' })])
  expect(line().textContent).toBe('Edited slow.ts')
  expect(container.querySelector('[data-change-counts]')).toBeNull()
})

test('an extension row opens its panel; one whose extension is off or gone is faint, with why, and opens nothing', () => {
  const shown = show([file('a.ts'), note])
  act(() => line().click())
  act(() => rows()[1]!.click())
  expect(shown.opened).toEqual([['notes', 'notes', { name: 'open', value: 'rc' }]])

  show([file('a.ts'), note], { names: { notes: 'Notes' }, on: [], panels: [] }, shown)
  expect(rows()[1]!.getAttribute('aria-disabled')).toBe('true')
  expect(rows()[1]!.textContent).toContain('Notes is off')
  show([file('a.ts'), note], { names: {}, on: [], panels: [] }, shown)
  expect(rows()[1]!.textContent).toContain('Notes isn’t installed')
  act(() => rows()[1]!.click())
  expect(shown.opened).toHaveLength(1)
})

test('a lone change says it whole: a file folds straight to its diff, a note opens at once, a rule shows its own row', () => {
  const shown = show([file('src/pager.ts')])
  expect(line().textContent).toContain('Edited pager.ts')
  expect(line().textContent).toContain('+3')
  expect(line().textContent).toContain('−1')
  act(() => line().click())
  expect(shown.sent.at(-1)).toMatchObject({ type: 'changes.diff', diff: 0 })

  show([note], on, shown)
  expect(line().textContent).toContain('New note: Release checklist')
  act(() => line().click())
  expect(shown.opened.at(-1)).toEqual(['notes', 'notes', { name: 'open', value: 'rc' }])

  show([rule], on, shown)
  expect(container.querySelector('[data-changes-line="lone"] [data-note-view="memory:remembered"]')?.textContent).toBe('Remembered: tabs, not spaces')
  // Its row takes the column's width: a fit-to-content box squeezed the rule into one letter per line.
  const lone = container.querySelector<HTMLElement>('[data-changes-line="lone"]')!
  expect(lone.className).toContain('w-full')
  expect(lone.className).not.toContain('w-fit')
})

test('the line is an item of its own after the reply, and stays in view when the turn folds', () => {
  const at = '2026-12-14T00:00:00.000Z'
  const entries: ChatEntry[] = [
    { at, type: 'user.message', text: 'go' },
    { at, type: 'tool.started', toolId: 't1', name: 'Edit', kind: 'edit', summary: 'a.ts', input: {} },
    { at, type: 'tool.completed', toolId: 't1', output: 'ok' },
    { at, type: 'tool.started', toolId: 't2', name: 'Edit', kind: 'edit', summary: 'b.ts', input: {} },
    { at, type: 'tool.completed', toolId: 't2', output: 'ok' },
    { at, type: 'text.completed', text: 'Done.' },
    { at, type: 'turn.completed' },
    { at, type: 'turn.changes', key: 'k1', items: [file('a.ts'), file('b.ts')] },
    { at, type: 'user.message', text: 'next' },
  ] as ChatEntry[]
  const items: Item[] = itemsOf(entries, 0)
  expect(items.find((i) => i.kind === 'changes')).toMatchObject({ kind: 'changes', key: 'k1' })
  const rows = foldSteps(items, false)
  const kinds = rows.map((r) => ('steps' in r ? 'steps' : r.item.kind))
  expect(kinds).toEqual(['user', 'steps', 'text', 'changes', 'user'])
})

test('a turn’s saved rules are one row in the list, drawn by Memory with each Undo, and counted on the line', () => {
  const rules: ChangeItem = { ...rule, label: 'Remembered: tabs · Forgot: spaces', count: 2 }
  show([file('a.ts'), rules])
  expect(line().textContent).toContain('1 file · 2 rules changed')
  act(() => line().click())
  const row = rows().find((r) => r.dataset.changeRow === 'view')!
  // Memory can't draw here (no views offered), so the saved wording stands in.
  expect(row.querySelector('[data-note-view="memory:remembered"]')?.textContent).toBe('Remembered: tabs · Forgot: spaces')
  show([rules])
  expect(line().textContent).toContain('2 rules changed')
})
