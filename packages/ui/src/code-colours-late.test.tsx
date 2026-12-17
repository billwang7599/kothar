// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { expect, test, vi } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { coloursIn, loadColours } from './code-colours.ts'
import { ExtensionViewer } from './extension-view.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// The colouring code arrives only when the test lets it, however fast or slow the machine is.
const gate = vi.hoisted(() => {
  let open = () => {}
  const opened = new Promise<void>((done) => (open = done))
  return { open: () => open(), opened }
})
vi.mock('./highlight.ts', async (original) => {
  await gate.opened
  return original()
})

// The colouring code (highlight.ts) stays out of the window's main code: code views draw their text plain until it's
// in, then take their colours. Only colours change: the same text, lines and boxes, in the same font and size.
const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
const COLOUR = /^(tok-\S+|text-(text|muted))$/
const kept = (el: Element) => [...el.classList].filter((name) => !COLOUR.test(name)).join(' ')
// Each line's box: its classes other than colours, its text, and its line number.
const linesOf = (pre: Element) =>
  [...pre.children].map((line) => ({ kept: kept(line), text: line.textContent, number: line.querySelector('[aria-hidden="true"]')?.outerHTML }))

const CODE: ExtensionView = { type: 'code', text: 'const a = 1 // one\nexport function f() {\n  return "x"\n}\n', language: 'ts', lineNumbers: true }
const DIFF: ExtensionView = {
  type: 'diff',
  key: 'k',
  text: ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1,2 +1,2 @@', ' // total', '-const max = 50', '+const max = 100'].join('\n'),
}

test('code and diff views draw plain until the colours are in, then only their colours change', async () => {
  expect(coloursIn()).toBeUndefined()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() =>
    root.render(
      <Tooltip.Provider>
        <div data-view="code">
          <ExtensionViewer view={CODE} act={() => {}} extension="files" />
        </div>
        <div data-view="diff">
          <ExtensionViewer view={DIFF} act={() => {}} extension="git" />
        </div>
      </Tooltip.Provider>,
    ),
  )
  await frame()
  const pre = host.querySelector('[data-view="code"] pre')!
  const added = () => host.querySelector('[data-view="diff"] [data-line="6"]')!
  // Plain: no colours, the text in full, a diff's changed word already marked.
  expect(host.querySelector('[class*="tok-"]')).toBeNull()
  expect(pre.className).toContain('font-mono')
  expect(pre.className).toContain('text-xs')
  expect([...added().querySelectorAll('[data-changed]')].map((el) => el.textContent)).toEqual(['100'])
  const before = { pre: pre.className, lines: linesOf(pre), text: host.textContent, diffLines: linesOf(host.querySelector('[data-view="diff"] [data-line="6"]')!.parentElement!) }

  expect(coloursIn()).toBeUndefined()
  gate.open()
  await act(() => loadColours())
  await frame()
  expect(host.querySelector('[data-view="code"] pre')).toBe(pre)
  expect(pre.querySelector('.tok-keyword')?.textContent).toBe('const')
  expect(pre.querySelector('.tok-comment')?.textContent).toBe('// one')
  expect(added().querySelector('.tok-keyword')?.textContent).toBe('const')
  expect([...added().querySelectorAll('[data-changed]')].map((el) => el.textContent)).toEqual(['100'])
  // The same boxes, classes and text: only colours were added.
  expect(pre.className).toBe(before.pre)
  expect(linesOf(pre)).toEqual(before.lines)
  expect(linesOf(added().parentElement!)).toEqual(before.diffLines)
  expect(host.textContent).toBe(before.text)
  act(() => root.unmount())
  host.remove()
})
