// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { Tooltip } from 'radix-ui'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { PathText, Text, TextRow } from './text-row.tsx'

// What fits is measured in a browser (scripts/check-squeeze.mjs); jsdom has no layout. This holds what each part is.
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
const draw = (node: ReactNode) => {
  act(() => root.render(<Tooltip.Provider>{node}</Tooltip.Provider>))
  return container
}

test("a tool's name may wrap after its own marks, and still reads and copies as one name", () => {
  const name = draw(<Text kind="mono">mcp__a-b.c/list_all</Text>).querySelector('[data-text=mono]')!
  expect(name.textContent).toBe('mcp__a-b.c/list_all')
  expect(name.innerHTML).toBe('mcp__<wbr>a-<wbr>b.<wbr>c/<wbr>list_<wbr>all')
})

test('only a preview is ever cut, with its words in a tooltip while it is', () => {
  draw(
    <TextRow after={<b>12</b>}>
      <Text kind="name">Name</Text>
      <Text kind="value">3 tools</Text>
      <Text kind="preview">A long line</Text>
    </TextRow>,
  )
  const cut = [...container.querySelectorAll('[data-text]')].filter((el) => el.classList.contains('truncate'))
  expect(cut.map((el) => el.textContent)).toEqual(['A long line'])
  expect(cut[0]!.hasAttribute('data-hint-cut')).toBe(true)
  expect(container.firstElementChild!.lastElementChild!.textContent).toBe('12')
})

test('a path starts at the home folder and keeps its file name apart from the folders that shorten', () => {
  draw(<PathText path="/Users/someone/Library/Application Support/Kothar/AGENTS.md" />)
  expect(container.querySelector('[data-path-name]')!.textContent).toBe('AGENTS.md')
  expect(container.querySelector('[data-path-dir]')!.textContent).toContain('~/Library/Application Support/Kothar/')
  // Nothing to shorten, nothing to stop at with Tab.
  expect(container.querySelector('[data-text=path]')!.hasAttribute('tabindex')).toBe(false)
})
