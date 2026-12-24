// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer } from './extension-view.tsx'

// A long change: its lines sit in blocks the browser skips off screen, Show more draws only the new ones, and in a
// review's file section the diff grows with the page under a sticky header instead of scrolling in a box of its own.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
// Each test's diff has its own key: the view keeps a comment draft per key, so a draft one test left would show more
// lines in the next (the shuffled test pass).
let run = 0
beforeEach(() => {
  run++
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (view: ExtensionView, acted: ExtensionAction[] = []) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(a) => acted.push(a)} extension="git" />
      </Tooltip.Provider>,
    ),
  )

// n replaced lines: 2n rows of code under one hunk.
const big = (n: number) =>
  ['diff --git a/k.ts b/k.ts', '--- a/k.ts', '+++ b/k.ts', `@@ -1,${n} +1,${n} @@`, ...Array.from({ length: n }, (_, k) => `-old ${k + 1}`), ...Array.from({ length: n }, (_, k) => `+new ${k + 1}`)].join('\n')
const diff = (over: Partial<Extract<ExtensionView, { type: 'diff' }>> = {}): Extract<ExtensionView, { type: 'diff' }> => ({
  type: 'diff',
  key: `big-${run}`,
  text: big(500),
  comment: 'comment',
  maxLines: 400,
  ...over,
})
const section = (child: ExtensionView): ExtensionView => ({ type: 'section', title: 'k.ts', fold: 'fold', children: [child] })

const blocks = () => [...host.querySelectorAll<HTMLElement>('[data-diff-block]')]
const lineWith = (text: string) => [...host.querySelectorAll<HTMLElement>('[data-line]')].find((l) => l.textContent?.endsWith(text))
const more = () => [...host.querySelectorAll('button')].find((b) => /^Show (more|all)$/.test(b.textContent ?? ''))
const showMore = () => act(() => more()!.click())
const press = (el: Element, key: string, shiftKey = false) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
  })

test('a long diff draws its rows in blocks of 200 the browser can skip off screen, each sized from its rows', () => {
  draw(diff())
  // The hunk header and 400 lines: rows 0-404 (four of git's header lines hidden) in blocks of 200.
  expect(blocks()).toHaveLength(3)
  const first = blocks()[0]!
  expect(first.getAttribute('style')).toMatch(/content-visibility: auto/)
  // The first block holds the hunk header and 196 lines, 18 px each, with git's four header lines drawing nothing.
  expect(first.getAttribute('style')).toMatch(/contain-intrinsic-block-size: auto 3546px/)
  expect(first.querySelectorAll('[data-line]')).toHaveLength(197)
})

test('with up to 10,000 lines left Show all brings them in at once; past that, Show more brings a page', () => {
  draw(diff({ text: big(5_300), maxLines: 400 }))
  expect(more()!.textContent).toBe('Show more')
  showMore()
  expect(host.querySelector('[data-diff-more]')!.textContent).toContain('Showing 800 of 10,600 lines')
  expect(more()!.textContent).toBe('Show all')
})

test('after Show all, a file that grows far longer still stops at a limit', () => {
  draw(diff({ text: big(300), maxLines: 400 }))
  showMore()
  expect(more()).toBeUndefined()
  draw(diff({ text: big(6_000), maxLines: 400 }))
  expect(host.querySelector('[data-diff-more]')!.textContent).toContain('Showing 10,400 of 12,000 lines')
  expect(more()!.textContent).toBe('Show all')
})

test('Show more leaves the blocks already drawn as they are and adds the new ones', () => {
  draw(diff())
  const before = blocks()
  const row = lineWith('old 10')!
  const changed: Node[] = []
  const watch = new MutationObserver((records) => changed.push(...records.map((r) => r.target)))
  watch.observe(before[0]!, { subtree: true, childList: true, attributes: true, characterData: true })
  showMore()
  watch.disconnect()
  expect(blocks().length).toBeGreaterThan(before.length)
  expect(blocks()[0]).toBe(before[0])
  expect(lineWith('old 10')).toBe(row)
  expect(changed).toEqual([])
})

test('a line in a block Show more didn\u2019t draw again still acts on what the diff holds now', () => {
  const acted: ExtensionAction[] = []
  draw(diff(), acted)
  showMore()
  // Arrow keys from the first line, then a range taken with Shift: the block's handlers see the cursor as it is now.
  const first = lineWith('old 1')!
  act(() => first.focus())
  press(first, 'ArrowDown')
  expect(document.activeElement).toBe(lineWith('old 2'))
  press(document.activeElement!, 'ArrowDown', true)
  press(document.activeElement!, 'c')
  const box = host.querySelector<HTMLTextAreaElement>('[data-comment-box] textarea')!
  expect(box.getAttribute('aria-label')).toBe('Comment on these lines')
  // And a line past the old page (the new block) takes a comment too.
  act(() => lineWith('new 300')!.click())
  expect(host.querySelector('[data-comment-box] textarea')!.getAttribute('aria-label')).toBe('Comment on this line')
})

test('in a review\u2019s file section the diff grows with the page under a sticky header; in the chat it keeps its box', () => {
  draw(section(diff()))
  const box = host.querySelector<HTMLElement>('[data-diff]')!
  expect(box.className).not.toMatch(/max-h-480|overflow-y-auto/)
  const header = host.querySelector<HTMLElement>('[data-section] > [data-stuck]')!
  expect(header.className).toMatch(/\bsticky top-0\b/)
  expect(header.getAttribute('style')).toMatch(/background/)

  draw(diff())
  expect(host.querySelector<HTMLElement>('[data-diff]')!.className).toMatch(/\bmax-h-480\b/)
  expect(host.querySelector('[data-stuck]')).toBeNull()
})

test('a section without a diff, or one whose diff fills the popup, doesn\u2019t stick', () => {
  draw(section({ type: 'text', text: 'Hello' }))
  expect(host.querySelector('[data-stuck]')).toBeNull()
  draw(section(diff({ fill: true })))
  expect(host.querySelector('[data-stuck]')).toBeNull()
  expect(host.querySelector<HTMLElement>('[data-diff]')!.className).toMatch(/overflow-y-auto/)
})
