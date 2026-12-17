// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer } from './extension-view.tsx'
import { diffLines, paintDiff, type Painted } from './diff-view.tsx'
import { languageOfPath, loadColours } from './code-colours.ts'
import { highlightLines } from './highlight.ts'
import { changedWords } from './word-diff.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Diffs colour once the late colouring code is in (code-colours.ts).
beforeAll(() => loadColours())

const paint = (text: string) => {
  const lines = diffLines(text)
  return { lines, painted: paintDiff(lines, lines.length) }
}
const classes = (p: Painted | undefined) => (p?.pieces ?? []).map((piece) => piece.className ?? '').join(' ')
const changed = (p: Painted | undefined) => (p?.pieces ?? []).filter((piece) => piece.changed).map((piece) => piece.text)

test('a file name gives the language Kothar colours it in, or none', () => {
  expect(languageOfPath('src/cart.ts')).toBe('ts')
  expect(languageOfPath('app/Billing.PY')).toBe('py')
  expect(languageOfPath('deploy/ci.yml')).toBe('yml')
  expect(languageOfPath('cmd/main.go')).toBe('go')
  expect(languageOfPath('Makefile')).toBeUndefined()
  expect(languageOfPath('src/lib.rs')).toBeUndefined()
  expect(languageOfPath('.env')).toBeUndefined()
})

test('a renamed file is coloured as its new name, a deleted one as its old name', () => {
  const renamed = paint(
    ['diff --git a/old.txt b/new.py', 'similarity index 90%', 'rename from old.txt', 'rename to new.py', '--- a/old.txt', '+++ b/new.py', '@@ -1 +1 @@', '-x = 1', '+x = "one"'].join('\n'),
  )
  expect(classes(renamed.painted.get(8))).toContain('tok-string')
  const deleted = paint(['diff --git a/gone.py b/gone.py', 'deleted file mode 100644', '--- a/gone.py', '+++ /dev/null', '@@ -1 +0,0 @@', '-def gone(): pass'].join('\n'))
  expect(classes(deleted.painted.get(5))).toContain('tok-keyword')
})

test('each side of a hunk colours as continuous text, so a comment open across lines stays a comment', () => {
  const { painted } = paint(['--- a/cart.ts', '+++ b/cart.ts', '@@ -1,4 +1,4 @@', ' /**', '- * so rounding never drifts.', '+ * so totals never drift.', ' */', ' const x = 1'].join('\n'))
  expect(classes(painted.get(4))).toContain('tok-comment')
  expect(classes(painted.get(5))).toContain('tok-comment')
  expect(classes(painted.get(6))).toContain('tok-comment')
  expect(classes(painted.get(7))).toContain('tok-keyword')
  expect(painted.get(4)!.coloured).toBe(true)
})

test('a language Kothar does not know stays plain, keeping its changed words', () => {
  const { painted } = paint(['--- a/lib.rs', '+++ b/lib.rs', '@@ -1,2 +1,2 @@', ' fn main() {}', '-let total = 50;', '+let total = 100;'].join('\n'))
  expect(painted.has(3)).toBe(false)
  expect(painted.get(4)!.coloured).toBe(false)
  expect(changed(painted.get(4))).toEqual(['50'])
  expect(changed(painted.get(5))).toEqual(['100'])
  expect(highlightLines('fn main() {}', 'rs')).toBeUndefined()
})

test('removed lines pair in order with the added lines after them', () => {
  const { painted } = paint(['--- a/a.py', '+++ b/a.py', '@@ -1,2 +1,3 @@', '-a = 1', '-b = 2', '+a = 10', '+b = 20', '+c = 3'].join('\n'))
  expect(changed(painted.get(3))).toEqual(['1'])
  expect(changed(painted.get(5))).toEqual(['10'])
  expect(changed(painted.get(4))).toEqual(['2'])
  expect(changed(painted.get(6))).toEqual(['20'])
  expect(changed(painted.get(7))).toEqual([])
})

test('changed words: identical, a small change, too different to mark, and spaces only', () => {
  expect(changedWords('return sum', 'return sum')).toEqual({ before: [], after: [] })
  expect(changedWords('sum += item.price * qty', 'sum += item.unitPrice * qty')).toEqual({ before: [[12, 17]], after: [[12, 21]] })
  expect(changedWords('return sum', 'throw new Error("no cart")')).toBeUndefined()
  expect(changedWords('MAX = 50', 'MAX  = 50')).toEqual({ before: [[3, 4]], after: [[3, 5]] })
  expect(changedWords('\tif (x)', '    if (x)')).toEqual({ before: [[0, 1]], after: [[0, 4]] })
})

test('paging in more lines paints only the hunk that grew', () => {
  const body = Array.from({ length: 10 }, (_, i) => `+const n${i} = ${i}`)
  const lines = diffLines(['--- /dev/null', '+++ b/n.ts', '@@ -0,0 +1,10 @@', ...body].join('\n'))
  const cache = new Map<string, Map<number, Painted>>()
  const first = paintDiff(lines, 8, cache)
  expect(first.has(7)).toBe(true)
  expect(first.has(8)).toBe(false)
  const all = paintDiff(lines, lines.length, cache)
  expect(classes(all.get(12))).toContain('tok-keyword')
  expect(cache.size).toBe(2)
})

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

test('the diff view paints plain, then coloured code and changed words, without changing a line’s text or name', async () => {
  const text = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1,2 +1,2 @@', ' // total', '-const max = 50', '+const max = 100'].join('\n')
  const view: ExtensionView = { type: 'diff', key: 'k', text, comment: 'comment' }
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={() => {}} extension="git" />
      </Tooltip.Provider>,
    ),
  )
  expect(host.querySelector('[data-line="6"] .tok-keyword')).toBeNull()
  await act(() => new Promise((done) => requestAnimationFrame(() => done(undefined))))
  const added = host.querySelector('[data-line="6"]') as HTMLElement
  expect(added.textContent).toContain('+const max = 100')
  expect(added.getAttribute('aria-label')).toBe('added line 2: const max = 100')
  expect(added.querySelector('.tok-keyword')?.textContent).toBe('const')
  expect([...added.querySelectorAll('[data-changed]')].map((el) => el.textContent)).toEqual(['100'])
  expect(added.querySelector('[data-changed]')?.className).toContain('bg-green/20')
  expect(host.querySelector('[data-line="5"] [data-changed]')?.className).toContain('bg-red/20')
  expect(host.querySelector('[data-line="4"] .tok-comment')?.textContent).toBe('// total')
})
